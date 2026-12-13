const { AttachmentBuilder, AuditLogEvent, ChannelType, ContainerBuilder, PermissionFlagsBits, TextDisplayBuilder, client, isLockdownIntact, lockdownChannel, sendLog } = require('./shared');

// ═════════════════════════════════════════════════════════════════════════
// ── Server Logging System ────────────────────────────────────────────────
// Six dedicated log channels, configured per-guild via /config (see the
// channels object in models/GuildConfig.js). Every handler here
// is independent and wrapped in its own try/catch so a fault in one never
// takes down another or the bot itself.
// ═════════════════════════════════════════════════════════════════════════

function truncateText(str, max = 950) {
  if (!str) return '*(empty)*';
  const clipped = str.length > max ? `${str.slice(0, max)}...` : str;
  return clipped.replace(/```/g, '\u200b`\u200b`\u200b`'); // defang stray code fences
}

// ── Audit-log attribution ────────────────────────────────────────────────
// Gateway events (role added, channel edited, ...) don't say WHO did it -
// only the audit log does. These helpers find the matching audit entry
// for an event (by type + target, with a short retry loop for Discord's
// audit-log propagation delay) so log posts can name the executor and
// quote the audit reason when one was given.
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function cleanInline(value) {
  return String(value ?? 'None').replace(/[`\r\n]/g, ' ').trim() || 'None';
}

function auditText(entry) {
  try {
    return JSON.stringify({
      target: entry?.target?.id,
      targetCode: entry?.target?.code,
      extra: entry?.extra,
      changes: entry?.changes ? [...entry.changes.values()].map(c => ({ key: c.key, old: c.old, next: c.new })) : undefined
    });
  } catch { return ''; }
}

async function findAuditEntry(guild, types, matcher, eventAt) {
  if (!guild?.fetchAuditLogs) return null;
  let best = null;
  for (const type of Array.isArray(types) ? types : [types]) {
    const logs = await guild.fetchAuditLogs({ type, limit: 20 }).catch(() => null);
    for (const entry of logs?.entries?.values() || []) {
      const ts = entry.createdTimestamp;
      if (!ts || ts < eventAt - 5000 || ts > Date.now() + 2000 || !entry.executor) continue;
      let matches = false;
      try { matches = !!matcher(entry); } catch { matches = false; }
      if (matches && (!best || ts > best.createdTimestamp)) best = entry;
    }
  }
  return best;
}

async function findAuditEntryDelayed(guild, types, matcher, eventAt) {
  // Audit entries can take a couple of seconds to become visible, so
  // retry a few times instead of logging "unknown" on the first miss.
  for (const wait of [0, 1200, 2800, 4000]) {
    if (wait) await sleep(wait);
    const entry = await findAuditEntry(guild, types, matcher, eventAt).catch(() => null);
    if (entry) return entry;
  }
  return null;
}

function attributionLine(entry, label = 'Changed By') {
  if (!entry?.executor) return `> **${label}:** Unknown (no matching audit log entry found)`;
  const who = `${entry.executor.toString()} (${entry.executor.tag} \u00b7 \`${entry.executor.id}\`)`;
  const reason = entry.reason ? `\n> **Audit Reason:** ${truncateText(entry.reason, 300)}` : '';
  return `> **${label}:** ${who}${reason}`;
}

// ── Exact-diff helpers ───────────────────────────────────────────────────
function permissionArray(field) {
  if (!field) return [];
  if (typeof field.toArray === 'function') return field.toArray();
  return Object.entries(PermissionFlagsBits).filter(([, bit]) => typeof bit === 'bigint' && (field & bit) === bit).map(([name]) => name);
}

function permissionDiff(oldField, newField) {
  const oldSet = new Set(permissionArray(oldField));
  const newSet = new Set(permissionArray(newField));
  return {
    added: [...newSet].filter(p => !oldSet.has(p)),
    removed: [...oldSet].filter(p => !newSet.has(p))
  };
}

function formatNames(names, max = 600) {
  return names?.length ? truncateText(names.join(', '), max) : 'None';
}

function bitfieldDiffClause(label, oldField, newField) {
  const { added, removed } = permissionDiff(oldField, newField);
  const parts = [];
  if (added.length) parts.push(`added ${formatNames(added, 250)}`);
  if (removed.length) parts.push(`removed ${formatNames(removed, 250)}`);
  return parts.length ? `${label}: ${parts.join('; ')}` : null;
}

function roleSnapshotLines(role) {
  return [
    `**Name:** \`${cleanInline(role.name)}\``,
    `**Color:** \`${role.hexColor || 'None'}\``,
    `**Hoisted:** \`${role.hoist}\``,
    `**Mentionable:** \`${role.mentionable}\``,
    `**Position:** \`${role.position}\``,
    ...(role.managed ? [`**Managed:** \`true\``] : []),
    `**Permissions:** ${formatNames(permissionArray(role.permissions), 900)}`
  ];
}

function overwriteTargetLabel(guild, overwrite) {
  if (overwrite.id === guild.id) return '@everyone';
  const role = guild.roles.cache.get(overwrite.id);
  if (role) return `<@&${overwrite.id}> (${cleanInline(role.name)})`;
  const member = guild.members.cache.get(overwrite.id);
  if (member) return `${member.toString()} (${cleanInline(member.user?.tag || overwrite.id)})`;
  return `${overwrite.type === 0 ? 'Role' : 'Member'} \`${overwrite.id}\``;
}

function overwriteSummary(overwrite) {
  return `allow ${formatNames(permissionArray(overwrite.allow), 250)}; deny ${formatNames(permissionArray(overwrite.deny), 250)}`;
}

function overwriteSnapshotLines(channel) {
  const overwrites = [...(channel.permissionOverwrites?.cache?.values() || [])];
  if (!overwrites.length) return [];
  const lines = overwrites.slice(0, 10).map(ow => `**Overwrite ${overwriteTargetLabel(channel.guild, ow)}:** ${overwriteSummary(ow)}`);
  if (overwrites.length > 10) lines.push(`**Overwrites:** ...and ${overwrites.length - 10} more`);
  return lines;
}

function permissionOverwriteDiffLines(oldChannel, newChannel) {
  const oldMap = oldChannel.permissionOverwrites?.cache;
  const newMap = newChannel.permissionOverwrites?.cache;
  if (!oldMap || !newMap) return [];
  const lines = [];
  for (const id of new Set([...oldMap.keys(), ...newMap.keys()])) {
    const before = oldMap.get(id);
    const after = newMap.get(id);
    const label = overwriteTargetLabel(newChannel.guild, after || before);
    if (!before && after) {
      lines.push(`**Overwrite Added ${label}:** ${overwriteSummary(after)}`);
    } else if (before && !after) {
      lines.push(`**Overwrite Removed ${label}:** was ${overwriteSummary(before)}`);
    } else if (before && after) {
      const clauses = [bitfieldDiffClause('allow', before.allow, after.allow), bitfieldDiffClause('deny', before.deny, after.deny)].filter(Boolean);
      if (clauses.length) lines.push(`**Overwrite Updated ${label}:** ${clauses.join('; ')}`);
    }
  }
  return lines;
}

// Role IDs an audit entry added/removed (MemberRoleUpdate changes use
// $add/$remove keys holding [{id, name}] arrays).
function auditRoleChangeIds(entry) {
  const ids = new Set();
  for (const change of entry?.changes?.values() || []) {
    if (change.key !== '$add' && change.key !== '$remove') continue;
    const values = Array.isArray(change.new) ? change.new : Array.isArray(change.old) ? change.old : [];
    for (const value of values) {
      const id = typeof value === 'string' ? value : value?.id;
      if (id) ids.add(String(id));
    }
  }
  return ids;
}

// ── Message Logs: edits, deletes, bulk deletes ───────────────────────────
client.on('messageUpdate', async (oldMessage, newMessage) => {
  try {
    const author = newMessage.author || oldMessage.author;
    if (!newMessage.guild || !author || author.bot) return;
    if (!oldMessage.partial && !newMessage.partial && oldMessage.content === newMessage.content) return; // not a text edit (embed load, reaction, etc)

    const beforeText = oldMessage.partial ? '*(not cached - unavailable)*' : truncateText(oldMessage.content);
    const afterText = newMessage.partial ? '*(not cached - unavailable)*' : truncateText(newMessage.content);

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

    const contentText = message.partial ? '*(not cached - unavailable)*' : truncateText(message.content);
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
        return `[${time}] (uncached message, id: ${m.id}) - content unavailable`;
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
      ? transcriptText.slice(0, MAX_TRANSCRIPT_CHARS) + '\n\n[...truncated - transcript exceeded the maximum file size...]'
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
    const eventAt = Date.now();
    const changes = [];
    if (oldGuild.name !== newGuild.name) changes.push(`**Name:** \`${oldGuild.name}\` -> \`${newGuild.name}\``);
    if (oldGuild.iconURL() !== newGuild.iconURL()) changes.push(`**Icon:** ${oldGuild.iconURL() ? (newGuild.iconURL() ? 'Changed' : 'Removed') : 'Added'}`);
    if (oldGuild.bannerURL() !== newGuild.bannerURL()) changes.push(`**Banner:** ${oldGuild.bannerURL() ? (newGuild.bannerURL() ? 'Changed' : 'Removed') : 'Added'}`);
    if (oldGuild.splashURL?.() !== newGuild.splashURL?.()) changes.push(`**Splash:** ${oldGuild.splashURL?.() ? (newGuild.splashURL?.() ? 'Changed' : 'Removed') : 'Added'}`);
    if (oldGuild.discoverySplashURL?.() !== newGuild.discoverySplashURL?.()) changes.push(`**Discovery Splash:** ${oldGuild.discoverySplashURL?.() ? (newGuild.discoverySplashURL?.() ? 'Changed' : 'Removed') : 'Added'}`);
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
    if (oldGuild.preferredLocale !== newGuild.preferredLocale) changes.push(`**Preferred Locale:** \`${oldGuild.preferredLocale}\` -> \`${newGuild.preferredLocale}\``);
    if (oldGuild.defaultMessageNotifications !== newGuild.defaultMessageNotifications) changes.push(`**Default Notifications:** \`${oldGuild.defaultMessageNotifications}\` -> \`${newGuild.defaultMessageNotifications}\``);
    if (oldGuild.vanityURLCode !== newGuild.vanityURLCode) changes.push(`**Vanity URL Code:** \`${oldGuild.vanityURLCode || 'None'}\` -> \`${newGuild.vanityURLCode || 'None'}\``);
    if (oldGuild.afkChannelId !== newGuild.afkChannelId) changes.push(`**AFK Channel:** ${oldGuild.afkChannelId ? `<#${oldGuild.afkChannelId}>` : 'None'} -> ${newGuild.afkChannelId ? `<#${newGuild.afkChannelId}>` : 'None'}`);
    if (oldGuild.afkTimeout !== newGuild.afkTimeout) changes.push(`**AFK Timeout:** \`${oldGuild.afkTimeout}s\` -> \`${newGuild.afkTimeout}s\``);
    if (oldGuild.systemChannelId !== newGuild.systemChannelId) changes.push(`**System Channel:** ${oldGuild.systemChannelId ? `<#${oldGuild.systemChannelId}>` : 'None'} -> ${newGuild.systemChannelId ? `<#${newGuild.systemChannelId}>` : 'None'}`);
    if (oldGuild.rulesChannelId !== newGuild.rulesChannelId) changes.push(`**Rules Channel:** ${oldGuild.rulesChannelId ? `<#${oldGuild.rulesChannelId}>` : 'None'} -> ${newGuild.rulesChannelId ? `<#${newGuild.rulesChannelId}>` : 'None'}`);
    if (oldGuild.publicUpdatesChannelId !== newGuild.publicUpdatesChannelId) changes.push(`**Community Updates Channel:** ${oldGuild.publicUpdatesChannelId ? `<#${oldGuild.publicUpdatesChannelId}>` : 'None'} -> ${newGuild.publicUpdatesChannelId ? `<#${newGuild.publicUpdatesChannelId}>` : 'None'}`);

    if (changes.length === 0) return;

    const auditEntry = await findAuditEntryDelayed(newGuild, AuditLogEvent.GuildUpdate, e => e.target?.id === newGuild.id, eventAt).catch(() => null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Server Settings Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(`${changes.map(c => `> ${c}`).join('\n')}\n\n${attributionLine(auditEntry)}`, 3000))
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
    const eventAt = Date.now();
    const roles = member.roles?.cache?.filter(r => r.id !== member.guild.id).map(r => r.name).join(', ') || 'None';
    const auditEntry = await findAuditEntryDelayed(member.guild, [AuditLogEvent.MemberKick, AuditLogEvent.MemberBanAdd], e => e.target?.id === member.id, eventAt).catch(() => null);
    const departureLine = auditEntry
      ? attributionLine(auditEntry, auditEntry.type === AuditLogEvent.MemberBanAdd ? 'Banned By' : 'Kicked By')
      : '> **Departure:** Left the server (no kick/ban audit entry found)';

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Member Left`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User:** ${member.user.tag} (\`${member.id}\`)\n` +
          `> **Roles:** ${truncateText(roles, 500)}\n` +
          `${departureLine}\n` +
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
    const eventAt = Date.now();
    const changes = [];
    const nicknameChanged = oldMember.nickname !== newMember.nickname;
    if (nicknameChanged) changes.push(`**Nickname:** \`${cleanInline(oldMember.nickname || oldMember.user.username)}\` -> \`${cleanInline(newMember.nickname || newMember.user.username)}\``);
    if (oldMember.avatar !== newMember.avatar) changes.push(`**Avatar:** Changed`);
    const oldTimeout = oldMember.communicationDisabledUntilTimestamp || 0;
    const newTimeout = newMember.communicationDisabledUntilTimestamp || 0;
    if (oldTimeout !== newTimeout) {
      changes.push(newTimeout > Date.now()
        ? `**Timeout:** Until <t:${Math.floor(newTimeout / 1000)}:F> (<t:${Math.floor(newTimeout / 1000)}:R>)`
        : '**Timeout:** Removed');
    }
    if (oldMember.pending !== newMember.pending) changes.push(`**Membership Screening:** \`${oldMember.pending}\` -> \`${newMember.pending}\``);
    if ((typeof oldMember.deaf === 'boolean' || typeof newMember.deaf === 'boolean') && oldMember.deaf !== newMember.deaf) changes.push(`**Server Deafened:** \`${oldMember.deaf}\` -> \`${newMember.deaf}\``);
    if ((typeof oldMember.mute === 'boolean' || typeof newMember.mute === 'boolean') && oldMember.mute !== newMember.mute) changes.push(`**Server Muted:** \`${oldMember.mute}\` -> \`${newMember.mute}\``);
    if (changes.length === 0) return; // role changes are logged separately, in the role log section below

    const auditEntry = await findAuditEntryDelayed(newMember.guild, AuditLogEvent.MemberUpdate, e => e.target?.id === newMember.id, eventAt).catch(() => null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> ${nicknameChanged ? 'Nickname Changed' : 'Member Updated'}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **User:** ${newMember.user.tag} (\`${newMember.id}\`)\n\n` +
          changes.map(c => `> ${c}`).join('\n') +
          `\n\n${attributionLine(auditEntry)}`, 3000))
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
    const eventAt = Date.now();
    const auditEntry = invite.guild ? await findAuditEntryDelayed(invite.guild, AuditLogEvent.InviteDelete, e => e.target?.id === invite.channelId || auditText(e).includes(invite.code) || auditText(e).includes(invite.channelId), eventAt).catch(() => null) : null;
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Invite Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Code:** \`${invite.code}\`\n` +
          `> **Channel:** ${invite.channel?.toString() || 'Unknown'}\n` +
          (invite.inviter ? `> **Created By:** ${invite.inviter.tag} (\`${invite.inviter.id}\`)\n` : '') +
          `${attributionLine(auditEntry, 'Deleted By')}`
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
    const eventAt = Date.now();

    // Quarantine role lockdown - apply immediately to brand new channels
    // so there's never a window where the role has default (visible)
    // access before the next full sync catches it.
    lockdownChannel(channel).catch(err => console.error('[quarantineEnforcer] channelCreate lockdown fault:', err));

    const auditEntry = await findAuditEntryDelayed(channel.guild, AuditLogEvent.ChannelCreate, e => e.target?.id === channel.id, eventAt).catch(() => null);
    const snapshotLines = [
      `**Type:** \`${ChannelType[channel.type] || channel.type}\``,
      `**Category:** ${channel.parent ? `${cleanInline(channel.parent.name)} (\`${channel.parent.id}\`)` : 'None'}`,
      `**Position:** \`${channel.position}\``,
      ...(channel.topic ? [`**Topic:** ${truncateText(channel.topic, 300)}`] : []),
      ...(typeof channel.nsfw === 'boolean' ? [`**NSFW:** \`${channel.nsfw}\``] : []),
      ...(channel.rateLimitPerUser ? [`**Slowmode:** \`${channel.rateLimitPerUser}s\``] : []),
      ...(channel.bitrate ? [`**Bitrate:** \`${channel.bitrate}kbps\``] : []),
      ...(channel.userLimit ? [`**User Limit:** \`${channel.userLimit}\``] : []),
      ...overwriteSnapshotLines(channel)
    ];
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Channel Created`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **Channel:** ${channel.toString()} (\`${cleanInline(channel.name)}\`)\n\n` +
          snapshotLines.map(l => `> ${l}`).join('\n') +
          `\n\n${attributionLine(auditEntry, 'Created By')}`, 3000))
      );

    await sendLog(channel.guild, 'channelLog', container);
  } catch (err) {
    console.error('Channel create logging fault:', err);
  }
});

// Separate, general-purpose delete log - distinct from the anti-nuke mass
// deletion watchdog above, which only fires/alerts once a threshold is hit.
client.on('channelDelete', async (channel) => {
  try {
    if (!channel.guild) return;
    const eventAt = Date.now();
    const auditEntry = await findAuditEntryDelayed(channel.guild, AuditLogEvent.ChannelDelete, e => e.target?.id === channel.id, eventAt).catch(() => null);
    const snapshotLines = [
      `**Type:** \`${ChannelType[channel.type] || channel.type}\``,
      `**Category:** ${channel.parent ? `${cleanInline(channel.parent.name)} (\`${channel.parent.id}\`)` : 'None'}`,
      `**Position:** \`${channel.position}\``,
      ...(channel.topic ? [`**Topic:** ${truncateText(channel.topic, 300)}`] : []),
      ...(typeof channel.nsfw === 'boolean' ? [`**NSFW:** \`${channel.nsfw}\``] : []),
      ...(channel.rateLimitPerUser ? [`**Slowmode:** \`${channel.rateLimitPerUser}s\``] : []),
      ...(channel.bitrate ? [`**Bitrate:** \`${channel.bitrate}kbps\``] : []),
      ...(channel.userLimit ? [`**User Limit:** \`${channel.userLimit}\``] : []),
      ...overwriteSnapshotLines(channel)
    ]; 

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Channel Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **Channel:** \`${cleanInline(channel.name)}\` (\`${channel.id}\`)\n\n` +
          snapshotLines.map(l => `> ${l}`).join('\n') +
          `\n\n${attributionLine(auditEntry, 'Deleted By')}`, 3000))
      );

    await sendLog(channel.guild, 'channelLog', container);
  } catch (err) {
    console.error('Channel delete logging fault:', err);
  }
});

client.on('channelUpdate', async (oldChannel, newChannel) => {
  try {
    if (!newChannel.guild) return;
    const eventAt = Date.now();

    // Quarantine role self-heal - if this update touched permission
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
    if (oldChannel.parentId !== newChannel.parentId) changes.push(`**Category:** \`${cleanInline(oldChannel.parent?.name || 'None')}\` -> \`${cleanInline(newChannel.parent?.name || 'None')}\``);
    if (oldChannel.position !== newChannel.position) changes.push(`**Position:** \`${oldChannel.position}\` -> \`${newChannel.position}\``);
    if (oldChannel.bitrate !== newChannel.bitrate) changes.push(`**Bitrate:** \`${oldChannel.bitrate ?? 'None'}kbps\` -> \`${newChannel.bitrate ?? 'None'}kbps\``);
    if (oldChannel.userLimit !== newChannel.userLimit) changes.push(`**User Limit:** \`${oldChannel.userLimit ?? 'None'}\` -> \`${newChannel.userLimit ?? 'None'}\``);
    if (oldChannel.videoQualityMode !== newChannel.videoQualityMode) changes.push(`**Video Quality Mode:** \`${oldChannel.videoQualityMode}\` -> \`${newChannel.videoQualityMode}\``);
    if (oldChannel.defaultAutoArchiveDuration !== newChannel.defaultAutoArchiveDuration) changes.push(`**Default Auto-Archive Duration:** \`${oldChannel.defaultAutoArchiveDuration}\` -> \`${newChannel.defaultAutoArchiveDuration}\``);
    if (oldChannel.defaultThreadRateLimitPerUser !== newChannel.defaultThreadRateLimitPerUser) changes.push(`**Forum Slowmode:** \`${oldChannel.defaultThreadRateLimitPerUser ?? 'None'}s\` -> \`${newChannel.defaultThreadRateLimitPerUser ?? 'None'}s\``);
    if (Array.isArray(oldChannel.availableTags) && Array.isArray(newChannel.availableTags)) {
      const oldTagIds = new Set(oldChannel.availableTags.map(t => t.id));
      const newTagIds = new Set(newChannel.availableTags.map(t => t.id));
      const addedTags = newChannel.availableTags.filter(t => !oldTagIds.has(t.id)).map(t => cleanInline(t.name));
      const removedTags = oldChannel.availableTags.filter(t => !newTagIds.has(t.id)).map(t => cleanInline(t.name));
      if (addedTags.length) changes.push(`**Forum Tags Added:** ${formatNames(addedTags, 300)}`);
      if (removedTags.length) changes.push(`**Forum Tags Removed:** ${formatNames(removedTags, 300)}`);
    }

    const overwriteLines = permissionOverwriteDiffLines(oldChannel, newChannel);
    if (overwriteLines.length) {
      changes.push(...overwriteLines.slice(0, 12));
      if (overwriteLines.length > 12) changes.push(`...and ${overwriteLines.length - 12} more permission overwrite changes`);
    }

    if (changes.length === 0) return;

    const auditEntry = await findAuditEntryDelayed(newChannel.guild, [AuditLogEvent.ChannelUpdate, AuditLogEvent.ChannelOverwriteCreate, AuditLogEvent.ChannelOverwriteUpdate, AuditLogEvent.ChannelOverwriteDelete], e => e.target?.id === newChannel.id || auditText(e).includes(newChannel.id), eventAt).catch(() => null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Channel Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **Channel:** ${newChannel.toString()}\n\n` + changes.map(c => `> ${c}`).join('\n') +
          `\n\n${attributionLine(auditEntry)}`, 3000))
      );

    await sendLog(newChannel.guild, 'channelLog', container);
  } catch (err) {
    console.error('Channel update logging fault:', err);
  }
});

// ── Role Logs: creates, deletes, updates, member role add/remove ─────────
client.on('roleCreate', async (role) => {
  try {
    const eventAt = Date.now();
    const auditEntry = await findAuditEntryDelayed(role.guild, AuditLogEvent.RoleCreate, e => e.target?.id === role.id, eventAt).catch(() => null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Role Created`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **Role:** <@&${role.id}> (\`${role.id}\`)\n\n` +
          roleSnapshotLines(role).map(l => `> ${l}`).join('\n') +
          `\n\n${attributionLine(auditEntry, 'Created By')}`, 3000))
      );

    await sendLog(role.guild, 'roleLog', container);
  } catch (err) {
    console.error('Role create logging fault:', err);
  }
});

client.on('roleDelete', async (role) => {
  try {
    const eventAt = Date.now();
    const auditEntry = await findAuditEntryDelayed(role.guild, AuditLogEvent.RoleDelete, e => e.target?.id === role.id, eventAt).catch(() => null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Role Deleted`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **Role:** \`${cleanInline(role.name)}\` (\`${role.id}\`)\n\n` +
          roleSnapshotLines(role).map(l => `> ${l}`).join('\n') +
          `\n\n${attributionLine(auditEntry, 'Deleted By')}`, 3000))
      );

    await sendLog(role.guild, 'roleLog', container);
  } catch (err) {
    console.error('Role delete logging fault:', err);
  }
});

// General role-attribute log - distinct from the anti-nuke dangerous
// permission watchdog above, which only fires/alerts on a permission grant.
client.on('roleUpdate', async (oldRole, newRole) => {
  try {
    const eventAt = Date.now();
    const changes = [];
    if (oldRole.name !== newRole.name) changes.push(`**Name:** \`${oldRole.name}\` -> \`${newRole.name}\``);
    if (oldRole.hexColor !== newRole.hexColor) changes.push(`**Color:** \`${oldRole.hexColor}\` -> \`${newRole.hexColor}\``);
    if (oldRole.hoist !== newRole.hoist) changes.push(`**Hoisted:** \`${oldRole.hoist}\` -> \`${newRole.hoist}\``);
    if (oldRole.mentionable !== newRole.mentionable) changes.push(`**Mentionable:** \`${oldRole.mentionable}\` -> \`${newRole.mentionable}\``);
    if (oldRole.position !== newRole.position) changes.push(`**Position:** \`${oldRole.position}\` -> \`${newRole.position}\``);
    if (oldRole.iconURL?.() !== newRole.iconURL?.()) changes.push(`**Icon:** ${oldRole.iconURL?.() ? (newRole.iconURL?.() ? 'Changed' : 'Removed') : 'Added'}`);
    if (!oldRole.permissions.equals(newRole.permissions)) {
      const { added, removed } = permissionDiff(oldRole.permissions, newRole.permissions);
      if (added.length) changes.push(`**Permissions Added:** ${formatNames(added, 900)}`);
      if (removed.length) changes.push(`**Permissions Removed:** ${formatNames(removed, 900)}`);
    }

    if (changes.length === 0) return;

    const auditEntry = await findAuditEntryDelayed(newRole.guild, AuditLogEvent.RoleUpdate, e => e.target?.id === newRole.id, eventAt).catch(() => null);
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Role Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **Role:** <@&${newRole.id}> (${cleanInline(newRole.name)} · \`${newRole.id}\`)\n\n` + changes.map(c => `> ${c}`).join('\n') +
          `\n\n${attributionLine(auditEntry)}`, 3000))
      );

    await sendLog(newRole.guild, 'roleLog', container);
  } catch (err) {
    console.error('Role update logging fault:', err);
  }
});

// Member role add/remove - a separate guildMemberUpdate listener (Node's
// EventEmitter supports several listeners per event, same as the existing
// anti-nuke and nickname-log listeners above) since it's conceptually a
// role event, matching "roles being added to ppl or removed" in the request.
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    const eventAt = Date.now();
    const addedRoles = newMember.roles.cache.filter(r => !oldMember.roles.cache.has(r.id));
    const removedRoles = oldMember.roles.cache.filter(r => !newMember.roles.cache.has(r.id));
    if (addedRoles.size === 0 && removedRoles.size === 0) return;

    const formatRole = (r) => `<@&${r.id}> (${cleanInline(r.name)} \u00b7 \`${r.id}\`)`;
    const lines = [];
    if (addedRoles.size) lines.push(`**Added:** ${addedRoles.map(formatRole).join(', ')}`);
    if (removedRoles.size) lines.push(`**Removed:** ${removedRoles.map(formatRole).join(', ')}`);
    const expectedRoleIds = new Set([...addedRoles.map(r => r.id), ...removedRoles.map(r => r.id)]);
    const auditEntry = await findAuditEntryDelayed(newMember.guild, AuditLogEvent.MemberRoleUpdate, e => {
      if (e.target?.id !== newMember.id) return false;
      const changedIds = auditRoleChangeIds(e);
      return changedIds.size === 0 || [...expectedRoleIds].some(id => changedIds.has(id));
    }, eventAt).catch(() => null);

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Member Roles Updated`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(truncateText(
          `> **User:** ${newMember.toString()} (${newMember.user.tag} \u00b7 \`${newMember.id}\`)\n\n` + lines.map(l => `> ${l}`).join('\n') +
          `\n\n${attributionLine(auditEntry)}`, 3000))
      );

    await sendLog(newMember.guild, 'roleLog', container);
  } catch (err) {
    console.error('Member role-change logging fault:', err);
  }
});