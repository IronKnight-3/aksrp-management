const { AuditLogEvent, ContainerBuilder, DANGEROUS_PERMISSIONS, MASS_DELETE_THRESHOLD, MASS_DELETE_WINDOW_MS, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder, botState, channelDeletionTracker, client, isImmune, quarantineMember, sendModLogAlert } = require('./shared');

// ── Anti-Nuke Watchdog #1: dangerous role granted to a member ───────────────
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  const DEBUG = process.env.DEBUG_ANTINUKE !== 'false';
  const log = (...args) => { if (DEBUG) console.log('[antinuke:role-grant]', ...args); };

  try {
    const newlyAddedRoles = newMember.roles.cache.filter(r => !oldMember.roles.cache.has(r.id));
    if (newlyAddedRoles.size === 0) return;

    const dangerousRoles = newlyAddedRoles.filter(r => r.permissions.any(DANGEROUS_PERMISSIONS));
    if (dangerousRoles.size === 0) return;

    log(`${newMember.user.tag} received dangerous role(s): ${dangerousRoles.map(r => r.name).join(', ')}`);

    // Widened from 5s to 15s — Discord's audit log API has real propagation
    // delay, and by the time fetchAuditLogs()/members.fetch() below finish,
    // a 5s window was frequently missed entirely, causing this to silently
    // do nothing (no revert, no quarantine, no alert).
    const auditLogs = await newMember.guild.fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 5 }).catch(err => {
      log('fetchAuditLogs failed:', err.message);
      return null;
    });
    const entry = auditLogs?.entries.find(e => e.target?.id === newMember.id && Date.now() - e.createdTimestamp < 15000);
    const executor = entry?.executor;

    if (!executor) {
      log('ABORTING: no matching audit log entry found (could be propagation delay, or entry aged out of the 15s window)');
      return;
    }
    if (executor.id === client.user.id) {
      log('Skipping: this bot made the change itself (legitimate)');
      return;
    }

    const executorMember = await newMember.guild.members.fetch(executor.id).catch(() => null);
    const executorIsImmune = executorMember && isImmune(executorMember);
    const recipientIsImmune = isImmune(newMember);

    if (executorIsImmune) {
      log('Skipping entirely: granter is immune (legitimate staff action)');
      return;
    }

    // Recipient being immune only means we skip quarantining/reverting *them*
    // — the granter (not immune) still gets evaluated and quarantined below.
    const roleNames = dangerousRoles.map(r => `<@&${r.id}>`).join(', ');
    log(`Granter: ${executor.tag} | recipient immune: ${recipientIsImmune}`);

    let revertResults = ['Skipped — recipient is immune'];
    let targetQuarantined = false;

    if (!recipientIsImmune) {
      // Attempt to undo the damage: strip the newly granted dangerous role(s) back off
      revertResults = [];
      for (const role of dangerousRoles.values()) {
        const removed = await newMember.roles.remove(role.id, 'Auto-revert: dangerous permission grant').then(() => true).catch(err => {
          log(`Failed to revert role ${role.name}:`, err.message);
          return false;
        });
        revertResults.push(`${role.name}: ${removed ? 'Reverted' : 'Failed to revert'}`);
      }

      targetQuarantined = await quarantineMember(newMember, `Auto-quarantine: received dangerous role(s) (${roleNames}) from ${executor.tag}`).catch(err => {
        log('quarantineMember (target) failed:', err.message);
        return false;
      });
    }

    let executorQuarantined = false;
    if (executorMember) {
      executorQuarantined = await quarantineMember(executorMember, `Auto-quarantine: granted dangerous role(s) (${roleNames}) to ${newMember.user.tag}`).catch(err => {
        log('quarantineMember (executor) failed:', err.message);
        return false;
      });
    } else {
      log('Could not resolve executor as a guild member — they may have left');
    }

    log(`Result — target quarantined: ${targetQuarantined}, executor quarantined: ${executorQuarantined}`);

    const alertContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <a:xmark:1482372774684000306> Anti-Nuke: Dangerous Role Grant Detected`)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Target:** ${newMember.user.toString()} (\`${newMember.id}\`)${recipientIsImmune ? ' *(immune — not touched)*' : ''}\n` +
          `> **Granted By:** ${executor.toString()} (\`${executor.id}\`)\n` +
          `> **Role(s):** ${roleNames}\n\n` +
          `**Revert attempt:**\n${revertResults.join('\n')}\n\n` +
          `**Target quarantined:** ${recipientIsImmune ? 'N/A (immune)' : (targetQuarantined ? 'Yes' : 'Failed')}\n` +
          `**Granter quarantined:** ${executorMember ? (executorQuarantined ? 'Yes' : 'Failed') : 'Could not resolve member'}`
        )
      );

    botState.lastAntiNukeTrigger = {
      type: 'Dangerous Role Grant',
      detail: `${newMember.user.tag} received ${roleNames} from ${executor.tag}`,
      timestamp: Date.now()
    };

    await sendModLogAlert(newMember.guild, alertContainer);
  } catch (err) {
    console.error('Anti-nuke dangerous role watchdog fault:', err);
  }
});

// ── Anti-Nuke Watchdog #2: dangerous permission added directly to a role ────
client.on('roleUpdate', async (oldRole, newRole) => {
  try {
    const newlyGrantedPerms = DANGEROUS_PERMISSIONS.filter(perm => !oldRole.permissions.has(perm) && newRole.permissions.has(perm));
    if (newlyGrantedPerms.length === 0) return;

    const auditLogs = await newRole.guild.fetchAuditLogs({ type: AuditLogEvent.RoleUpdate, limit: 5 }).catch(() => null);
    const entry = auditLogs?.entries.find(e => e.target?.id === newRole.id && Date.now() - e.createdTimestamp < 5000);
    const executor = entry?.executor;

    if (!executor || executor.id === client.user.id) return;

    const executorMember = await newRole.guild.members.fetch(executor.id).catch(() => null);
    if (executorMember && isImmune(executorMember)) return; // legitimate action by immune staff

    // Auto-revert: restore the role's permission set to what it was before
    const reverted = await newRole.setPermissions(oldRole.permissions, 'Auto-revert: dangerous permission added to role').then(() => true).catch(() => false);

    let executorQuarantined = false;
    if (executorMember) {
      executorQuarantined = await quarantineMember(executorMember, `Auto-quarantine: added dangerous permission(s) to role ${newRole.name}`).catch(() => false);
    }

    const alertContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <a:xmark:1482372774684000306> Anti-Nuke: Dangerous Role Edit Detected`)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Role:** <@&${newRole.id}> (\`${newRole.id}\`)\n` +
          `> **Edited By:** ${executor.toString()} (\`${executor.id}\`)\n` +
          `> **Permissions Added:** \`${newlyGrantedPerms.length}\` dangerous flag(s)\n\n` +
          `**Revert attempt:** ${reverted ? 'Role permissions restored' : 'Failed to revert'}\n` +
          `**Editor quarantined:** ${executorMember ? (executorQuarantined ? 'Yes' : 'Failed') : 'Could not resolve member'}`
        )
      );

    botState.lastAntiNukeTrigger = {
      type: 'Dangerous Role Edit',
      detail: `${newRole.name} edited by ${executor.tag} (+${newlyGrantedPerms.length} dangerous perm(s))`,
      timestamp: Date.now()
    };

    await sendModLogAlert(newRole.guild, alertContainer);
  } catch (err) {
    console.error('Anti-nuke role permission watchdog fault:', err);
  }
});

// ── Anti-Nuke Watchdog #3: mass channel deletion ─────────────────────────────
client.on('channelDelete', async (channel) => {
  try {
    if (!channel.guild) return;

    const auditLogs = await channel.guild.fetchAuditLogs({ type: AuditLogEvent.ChannelDelete, limit: 5 }).catch(() => null);
    const entry = auditLogs?.entries.find(e => e.target?.id === channel.id && Date.now() - e.createdTimestamp < 5000);
    const executor = entry?.executor;

    if (!executor || executor.id === client.user.id) return;

    const executorMember = await channel.guild.members.fetch(executor.id).catch(() => null);
    if (executorMember && isImmune(executorMember)) return; // immune, no tracking at all

    const snapshot = {
      name: channel.name,
      type: channel.type,
      parent: channel.parentId,
      position: channel.position,
      topic: channel.topic ?? undefined,
      nsfw: channel.nsfw ?? undefined,
      rateLimitPerUser: channel.rateLimitPerUser ?? undefined,
      bitrate: channel.bitrate ?? undefined,
      userLimit: channel.userLimit ?? undefined,
      permissionOverwrites: channel.permissionOverwrites?.cache?.map(o => ({ id: o.id, type: o.type, allow: o.allow, deny: o.deny })) ?? []
    };

    const now = Date.now();
    const existing = channelDeletionTracker.get(executor.id) || [];
    const recent = existing.filter(e => now - e.timestamp < MASS_DELETE_WINDOW_MS);
    recent.push({ timestamp: now, snapshot });
    channelDeletionTracker.set(executor.id, recent);

    if (recent.length < MASS_DELETE_THRESHOLD) return;

    // Threshold hit — clear tracker for this executor so we don't re-trigger on every subsequent deletion
    channelDeletionTracker.delete(executor.id);

    const quarantined = executorMember
      ? await quarantineMember(executorMember, `Auto-quarantine: deleted ${recent.length} channels within ${MASS_DELETE_WINDOW_MS / 1000}s`).catch(() => false)
      : false;

    // Best-effort restore of the deleted channels
    const restoreResults = [];
    for (const { snapshot: snap } of recent) {
      try {
        const created = await channel.guild.channels.create({
          name: snap.name,
          type: snap.type,
          parent: snap.parent || undefined,
          topic: snap.topic,
          nsfw: snap.nsfw,
          rateLimitPerUser: snap.rateLimitPerUser,
          bitrate: snap.bitrate,
          userLimit: snap.userLimit,
          permissionOverwrites: snap.permissionOverwrites,
          reason: 'Auto-restore after mass channel deletion detected'
        });
        restoreResults.push(`<#${created.id}> restored (was **${snap.name}**)`);
      } catch (err) {
        restoreResults.push(`Failed to restore **${snap.name}**: \`${err.message}\``);
      }
    }

    const alertContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <a:xmark:1482372774684000306> Anti-Nuke: Mass Channel Deletion Detected`)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User:** ${executor.toString()} (\`${executor.id}\`)\n` +
          `> **Channels Deleted:** \`${recent.length}\` within \`${MASS_DELETE_WINDOW_MS / 1000}\`s\n` +
          `> **Quarantined:** ${executorMember ? (quarantined ? 'Yes' : 'Failed') : 'Could not resolve member'}\n\n` +
          `**Restore attempt:**\n${restoreResults.join('\n')}\n\n` +
          `-# Restored channels are best-effort recreations (name, position, permissions) — message history cannot be recovered.`
        )
      );

    botState.lastAntiNukeTrigger = {
      type: 'Mass Channel Deletion',
      detail: `${executor.tag} deleted ${recent.length} channels`,
      timestamp: Date.now()
    };

    await sendModLogAlert(channel.guild, alertContainer);
  } catch (err) {
    console.error('Anti-nuke mass channel deletion watchdog fault:', err);
  }
});