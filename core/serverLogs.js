const { AttachmentBuilder, ChannelType, ContainerBuilder, TextDisplayBuilder, client, isLockdownIntact, lockdownChannel, sendLog } = require('./shared');

// ═════════════════════════════════════════════════════════════════════════
// ── Server Logging System ────────────────────────────────────────────────
// Six dedicated log channels, configured per-guild via /config (see the
// channels object in models/GuildConfig.js). Every handler here
// is independent and wrapped in its own try/catch so a fault in one never
// takes down another or the bot itself.
// ═════════════════════════════════════════════════════════════════════════

function truncateText(str, max = 950) {
  if (!str) return '*(empty)*';
  const clipped = str.length > max ? `${str.slice(0, max)}…` : str;
  return clipped.replace(/```/g, '\u200b`\u200b`\u200b`'); // defang stray code fences
}

// ── Message Logs: edits, deletes, bulk deletes ───────────────────────────
client.on('messageUpdate', async (oldMessage, newMessage) => {
  try {
    const author = newMessage.author || oldMessage.author;
    if (!newMessage.guild || !author || author.bot) return;
    if (!oldMessage.partial && !newMessage.partial && oldMessage.content === newMessage.content) return; // not a text edit (embed load, reaction, etc)

    const beforeText = oldMessage.partial ? '*(not cached — unavailable)*' : truncateText(oldMessage.content);
    const afterText = newMessage.partial ? '*(not cached — unavailable)*' : truncateText(newMessage.content);

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Message Edited`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Author:** ${author.tag} (\`${author.id}\`)\n` +
          `> **Channel:** ${newMessage.channel.toString()}\n` +
          `> **Jump:** [Click here](${newMessage.url})\n\n` +
          `**Before:**\n${beforeText}\n\n` +
          `**After:**\n${afterText}`
        )
      );

    await sendLog(newMessage.guild, 'messageLog', container);
  } catch (err) {
    console.error('Message edit logging fault:', err);
  }
});

client.on('messageDelete', async (message) => {
  try {
    if (!message.guild || message.author?.bot) return;

    const contentText = message.partial ? '*(not cached — unavailable)*' : truncateText(message.content);
    const attachments = message.attachments?.size
      ? `\n**Attachments:** ${message.attachments.map(a => a.url).join(', ')}`
      : '';

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Message Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Author:** ${message.author ? message.author.tag : 'Unknown'} (\`${message.author?.id || message.id}\`)\n` +
          `> **Channel:** ${message.channel.toString()}\n\n` +
          `**Content:**\n${contentText}${attachments}`
        )
      );

    await sendLog(message.guild, 'messageLog', container);
  } catch (err) {
    console.error('Message delete logging fault:', err);
  }
});

client.on('messageDeleteBulk', async (messages, channel) => {
  try {
    if (!channel.guild) return;

    // Sorted oldest -> newest for a natural reading order in the transcript.
    const sorted = [...messages.values()].sort((a, b) => (a.createdTimestamp || 0) - (b.createdTimestamp || 0));

    const transcriptLines = sorted.map(m => {
      const time = m.createdAt ? m.createdAt.toISOString() : 'unknown time';
      if (m.partial) {
        return `[${time}] (uncached message, id: ${m.id}) — content unavailable`;
      }
      const author = m.author ? `${m.author.tag} (${m.author.id})` : 'Unknown author';
      const content = m.content || '[no text content]';
      const attachments = m.attachments?.size
        ? `\n  Attachments: ${m.attachments.map(a => a.url).join(', ')}`
        : '';
      return `[${time}] ${author}:\n  ${content}${attachments}`;
    });

    const transcriptHeader =
      `Bulk message delete log\n` +
      `Channel: #${channel.name || channel.id} (${channel.id})\n` +
      `Guild: ${channel.guild.name} (${channel.guild.id})\n` +
      `Messages removed: ${messages.size}\n` +
      `Generated: ${new Date().toISOString()}\n` +
      `${'='.repeat(60)}\n\n`;

    const transcriptText = transcriptHeader + (transcriptLines.join('\n\n') || '(no message data available)');
    const MAX_TRANSCRIPT_CHARS = 7_000_000; // stays safely under Discord's 8MB non-boosted upload limit
    const finalTranscriptText = transcriptText.length > MAX_TRANSCRIPT_CHARS
      ? transcriptText.slice(0, MAX_TRANSCRIPT_CHARS) + '\n\n[...truncated — transcript exceeded the maximum file size...]'
      : transcriptText;
    const transcriptFile = new AttachmentBuilder(Buffer.from(finalTranscriptText, 'utf-8'), {
      name: `bulk-delete-${channel.id}-${Date.now()}.txt`
    });

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Bulk Message Delete`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Channel:** ${channel.toString()}\n` +
          `> **Messages Removed:** \`${messages.size}\`\n` +
          `> **Transcript:** Attached below`
        )
      );

    await sendLog(channel.guild, 'messageLog', container, [transcriptFile]);
  } catch (err) {
    console.error('Bulk message delete logging fault:', err);
  }
});

// ── Guild Update Logs ──────────────────────────────────────────────────────
client.on('guildUpdate', async (oldGuild, newGuild) => {
  try {
    const changes = [];
    if (oldGuild.name !== newGuild.name) changes.push(`**Name:** \`${oldGuild.name}\` -> \`${newGuild.name}\``);
    if (oldGuild.iconURL() !== newGuild.iconURL()) changes.push(`**Icon:** Changed`);
    if (oldGuild.bannerURL() !== newGuild.bannerURL()) changes.push(`**Banner:** Changed`);
    if (oldGuild.description !== newGuild.description) changes.push(`**Description:** \`${oldGuild.description || 'None'}\` -> \`${newGuild.description || 'None'}\``);
    if (oldGuild.ownerId !== newGuild.ownerId) {
      const [oldOwner, newOwner] = await Promise.all([
        client.users.fetch(oldGuild.ownerId).catch(() => null),
        client.users.fetch(newGuild.ownerId).catch(() => null)
      ]);
      changes.push(`**Owner:** ${oldOwner?.tag || oldGuild.ownerId} -> ${newOwner?.tag || newGuild.ownerId}`);
    }
    if (oldGuild.verificationLevel !== newGuild.verificationLevel) changes.push(`**Verification Level:** \`${oldGuild.verificationLevel}\` -> \`${newGuild.verificationLevel}\``);
    if (oldGuild.explicitContentFilter !== newGuild.explicitContentFilter) changes.push(`**Explicit Content Filter:** \`${oldGuild.explicitContentFilter}\` -> \`${newGuild.explicitContentFilter}\``);
    if (oldGuild.premiumTier !== newGuild.premiumTier) changes.push(`**Boost Tier:** \`${oldGuild.premiumTier}\` -> \`${newGuild.premiumTier}\``);

    if (changes.length === 0) return;

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Server Settings Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(changes.map(c => `> ${c}`).join('\n'))
      );

    await sendLog(newGuild, 'guildUpdateLog', container);
  } catch (err) {
    console.error('Guild update logging fault:', err);
  }
});

// ── Member Update Logs: nickname changes, joins, leaves ──────────────────
client.on('guildMemberAdd', async (member) => {
  try {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Member Joined`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User:** ${member.user.tag} (\`${member.id}\`)\n` +
          `> **Account Created:** <t:${Math.floor(member.user.createdTimestamp / 1000)}:R>\n` +
          `> **Member Count:** \`${member.guild.memberCount.toLocaleString()}\``
        )
      );

    await sendLog(member.guild, 'memberUpdateLog', container);
  } catch (err) {
    console.error('Member join logging fault:', err);
  }
});

client.on('guildMemberRemove', async (member) => {
  try {
    const roles = member.roles?.cache?.filter(r => r.id !== member.guild.id).map(r => r.name).join(', ') || 'None';

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Member Left`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User:** ${member.user.tag} (\`${member.id}\`)\n` +
          `> **Roles:** ${truncateText(roles, 500)}\n` +
          `> **Member Count:** \`${member.guild.memberCount.toLocaleString()}\``
        )
      );

    await sendLog(member.guild, 'memberUpdateLog', container);
  } catch (err) {
    console.error('Member leave logging fault:', err);
  }
});

client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    if (oldMember.nickname === newMember.nickname) return; // role changes are logged separately, in the role log section below

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Nickname Changed`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User:** ${newMember.user.tag} (\`${newMember.id}\`)\n` +
          `> **Before:** \`${oldMember.nickname || oldMember.user.username}\`\n` +
          `> **After:** \`${newMember.nickname || newMember.user.username}\``
        )
      );

    await sendLog(newMember.guild, 'memberUpdateLog', container);
  } catch (err) {
    console.error('Nickname change logging fault:', err);
  }
});

// ── Invite Logs ────────────────────────────────────────────────────────────
client.on('inviteCreate', async (invite) => {
  try {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Invite Created`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Code:** \`${invite.code}\`\n` +
          `> **Channel:** ${invite.channel?.toString() || 'Unknown'}\n` +
          `> **Created By:** ${invite.inviter ? invite.inviter.tag : 'Unknown'}\n` +
          `> **Max Uses:** \`${invite.maxUses || 'Unlimited'}\`\n` +
          `> **Expires:** ${invite.expiresTimestamp ? `<t:${Math.floor(invite.expiresTimestamp / 1000)}:R>` : 'Never'}`
        )
      );

    await sendLog(invite.guild, 'inviteLog', container);
  } catch (err) {
    console.error('Invite create logging fault:', err);
  }
});

client.on('inviteDelete', async (invite) => {
  try {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Invite Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Code:** \`${invite.code}\`\n` +
          `> **Channel:** ${invite.channel?.toString() || 'Unknown'}`
        )
      );

    await sendLog(invite.guild, 'inviteLog', container);
  } catch (err) {
    console.error('Invite delete logging fault:', err);
  }
});

// ── Channel Logs: creates, deletes, updates, permission changes ──────────
client.on('channelCreate', async (channel) => {
  try {
    if (!channel.guild) return;

    // Quarantine role lockdown — apply immediately to brand new channels
    // so there's never a window where the role has default (visible)
    // access before the next full sync catches it.
    lockdownChannel(channel).catch(err => console.error('[quarantineEnforcer] channelCreate lockdown fault:', err));

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Channel Created`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Channel:** ${channel.toString()} (\`${channel.name}\`)\n` +
          `> **Type:** \`${ChannelType[channel.type] || channel.type}\`\n` +
          `> **Category:** ${channel.parent ? channel.parent.name : 'None'}`
        )
      );

    await sendLog(channel.guild, 'channelLog', container);
  } catch (err) {
    console.error('Channel create logging fault:', err);
  }
});

// Separate, general-purpose delete log — distinct from the anti-nuke mass
// deletion watchdog above, which only fires/alerts once a threshold is hit.
client.on('channelDelete', async (channel) => {
  try {
    if (!channel.guild) return;

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Channel Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Channel:** \`${channel.name}\` (\`${channel.id}\`)\n` +
          `> **Category:** ${channel.parent ? channel.parent.name : 'None'}`
        )
      );

    await sendLog(channel.guild, 'channelLog', container);
  } catch (err) {
    console.error('Channel delete logging fault:', err);
  }
});

client.on('channelUpdate', async (oldChannel, newChannel) => {
  try {
    if (!newChannel.guild) return;

    // Quarantine role self-heal — if this update touched permission
    // overwrites and the quarantine role's lockdown no longer matches
    // (loosened accidentally or maliciously), reapply it immediately
    // rather than waiting for the next full sync.
    if (!(await isLockdownIntact(newChannel))) {
      lockdownChannel(newChannel).catch(err => console.error('[quarantineEnforcer] channelUpdate re-lock fault:', err));
    }

    const changes = [];
    if (oldChannel.name !== newChannel.name) changes.push(`**Name:** \`${oldChannel.name}\` -> \`${newChannel.name}\``);
    if (oldChannel.topic !== newChannel.topic) changes.push(`**Topic:** \`${oldChannel.topic || 'None'}\` -> \`${newChannel.topic || 'None'}\``);
    if (oldChannel.nsfw !== newChannel.nsfw) changes.push(`**NSFW:** \`${oldChannel.nsfw}\` -> \`${newChannel.nsfw}\``);
    if (oldChannel.rateLimitPerUser !== newChannel.rateLimitPerUser) changes.push(`**Slowmode:** \`${oldChannel.rateLimitPerUser || 0}s\` -> \`${newChannel.rateLimitPerUser || 0}s\``);
    if (oldChannel.parentId !== newChannel.parentId) changes.push(`**Category:** \`${oldChannel.parent?.name || 'None'}\` -> \`${newChannel.parent?.name || 'None'}\``);

    const oldOverwrites = oldChannel.permissionOverwrites?.cache;
    const newOverwrites = newChannel.permissionOverwrites?.cache;
    if (oldOverwrites && newOverwrites && (
      oldOverwrites.size !== newOverwrites.size ||
      [...newOverwrites.values()].some(ow => {
        const prev = oldOverwrites.get(ow.id);
        return !prev || !prev.allow.equals(ow.allow) || !prev.deny.equals(ow.deny);
      })
    )) {
      changes.push(`**Permission Overwrites:** Updated`);
    }

    if (changes.length === 0) return;

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Channel Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Channel:** ${newChannel.toString()}\n\n` + changes.map(c => `> ${c}`).join('\n')
        )
      );

    await sendLog(newChannel.guild, 'channelLog', container);
  } catch (err) {
    console.error('Channel update logging fault:', err);
  }
});

// ── Role Logs: creates, deletes, updates, member role add/remove ─────────
client.on('roleCreate', async (role) => {
  try {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Role Created`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`> **Role:** ${role.name} (\`${role.id}\`)`)
      );

    await sendLog(role.guild, 'roleLog', container);
  } catch (err) {
    console.error('Role create logging fault:', err);
  }
});

client.on('roleDelete', async (role) => {
  try {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Role Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`> **Role:** \`${role.name}\` (\`${role.id}\`)`)
      );

    await sendLog(role.guild, 'roleLog', container);
  } catch (err) {
    console.error('Role delete logging fault:', err);
  }
});

// General role-attribute log — distinct from the anti-nuke dangerous
// permission watchdog above, which only fires/alerts on a permission grant.
client.on('roleUpdate', async (oldRole, newRole) => {
  try {
    const changes = [];
    if (oldRole.name !== newRole.name) changes.push(`**Name:** \`${oldRole.name}\` -> \`${newRole.name}\``);
    if (oldRole.hexColor !== newRole.hexColor) changes.push(`**Color:** \`${oldRole.hexColor}\` -> \`${newRole.hexColor}\``);
    if (oldRole.hoist !== newRole.hoist) changes.push(`**Hoisted:** \`${oldRole.hoist}\` -> \`${newRole.hoist}\``);
    if (oldRole.mentionable !== newRole.mentionable) changes.push(`**Mentionable:** \`${oldRole.mentionable}\` -> \`${newRole.mentionable}\``);
    if (!oldRole.permissions.equals(newRole.permissions)) {
      const added = newRole.permissions.toArray().filter(p => !oldRole.permissions.has(p));
      const removed = oldRole.permissions.toArray().filter(p => !newRole.permissions.has(p));
      if (added.length) changes.push(`**Permissions Added:** \`${added.join(', ')}\``);
      if (removed.length) changes.push(`**Permissions Removed:** \`${removed.join(', ')}\``);
    }

    if (changes.length === 0) return;

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Role Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Role:** ${newRole.name}\n\n` + changes.map(c => `> ${c}`).join('\n')
        )
      );

    await sendLog(newRole.guild, 'roleLog', container);
  } catch (err) {
    console.error('Role update logging fault:', err);
  }
});

// Member role add/remove — a separate guildMemberUpdate listener (Node's
// EventEmitter supports several listeners per event, same as the existing
// anti-nuke and nickname-log listeners above) since it's conceptually a
// role event, matching "roles being added to ppl or removed" in the request.
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    const addedRoles = newMember.roles.cache.filter(r => !oldMember.roles.cache.has(r.id));
    const removedRoles = oldMember.roles.cache.filter(r => !newMember.roles.cache.has(r.id));
    if (addedRoles.size === 0 && removedRoles.size === 0) return;

    const lines = [];
    if (addedRoles.size) lines.push(`**Added:** ${addedRoles.map(r => r.name).join(', ')}`);
    if (removedRoles.size) lines.push(`**Removed:** ${removedRoles.map(r => r.name).join(', ')}`);

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Member Roles Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User:** ${newMember.user.tag} (\`${newMember.id}\`)\n\n` + lines.map(l => `> ${l}`).join('\n')
        )
      );

    await sendLog(newMember.guild, 'roleLog', container);
  } catch (err) {
    console.error('Member role-change logging fault:', err);
  }
});