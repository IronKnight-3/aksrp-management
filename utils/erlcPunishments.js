// ERLC in-game punishment tracking.

const {
  ContainerBuilder,
  TextDisplayBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags,
  PermissionFlagsBits
} = require('discord.js');

const erlc = require('./erlc');
const ErlcPunishment = require('../models/ErlcPunishment');
const Verification = require('../models/Verification');
const shifts = require('./shifts');
const { writeWebLog } = require('./webLog');

const ERLC_MOD_LOG_CHANNEL_ID = '1459609025783136389'; // universal - every punishment type
const BOLO_LOG_CHANNEL_ID = '1482048979217678419';     // BOLO approvals only
const ERLC_COMMAND_LOG_CHANNEL_ID = '1459609025552580750'; // where ER:LC's native webhook posts "Command Usage" embeds
const ERLC_LEAVE_LOG_CHANNEL_ID = '1459609025552580747';
const ERLC_JOIN_LOG_CHANNEL_ID = '1459609025552580748';
const ERLC_KILL_LOG_CHANNEL_ID = '1459609025552580746';
const ERLC_TEAM_LOG_CHANNEL_ID = '1573460512984014998';
const BOLO_APPROVER_ROLE_ID = '1482029595703378031';   // only this role can approve/deny a BOLO
const WARNING_ESCALATION_THRESHOLD = 3;
const KICK_REJOIN_WINDOW_MS = 30 * 60 * 1000; // 30 minutes
const BOT_STARTED_AT_UNIX = Math.floor(Date.now() / 1000);

const LOG_WARNING_BOLO_REGEX = /^:log\s+(warning|bolo)\s+(\S+)\s+(.+)$/i;
const LOG_PUNISH_REGEX = /^:log\s+punish\s+(\S+)\s+(warning|kick|ban|bolo)(?:\s+(.+))?$/i;
const LOG_TYPE_REGEX = /^:log\s+(warn(?:ing)?|kick|ban|bolo)\s+(\S+)\s+(.+)$/i;
const KICK_REGEX = /^:kick\s+(\S+)\s*(.*)$/i;
const BAN_REGEX = /^:ban\s+(\S+)\s*(.*)$/i;

const WEBHOOK_PLAYER_REGEX = /([A-Za-z0-9_]+):(\d+)\s+used the command:/i;

const lastJoinLogTimestampByGuild = new Map();
const cachedOnlinePlayersByGuild = new Map();
const previousPlayerTeamsByGuild = new Map();
const seenKillLogKeysByGuild = new Map();
const seenCommandLogKeysByGuild = new Map();

async function postErlcActivityLog(guild, channelId, { title, player, robloxId, details, timestamp }) {
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased()) {
    console.error(`[ERLC Activity] Log channel ${channelId} is unavailable in ${guild.name}.`);
    return false;
  }

  const time = Math.floor(timestamp || Date.now() / 1000);
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}\n-# ER:LC · ${guild.name}`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Player**\n\`${player || 'Unknown'}\`${robloxId ? ` · Roblox ID \`${robloxId}\`` : ''}\n\n` +
      `${details ? `**Details**\n${details}\n\n` : ''}` +
      `**Time**\n<t:${time}:F> · <t:${time}:R>`
    ));

  await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
  });
  return true;
}

function playerTeamSnapshot(players) {
  const snapshot = new Map();
  for (const item of players || []) {
    const [username, robloxId] = String(item.Player || '').split(':');
    if (!username) continue;
    const key = robloxId || username.toLowerCase();
    snapshot.set(key, { username, robloxId: robloxId || null, team: item.Team || 'Unknown team' });
  }
  return snapshot;
}

function splitErlcPlayer(value) {
  const [username, robloxId] = String(value || 'Unknown').split(':');
  return { username: username || 'Unknown', robloxId: robloxId || null };
}

function killLogKey(entry) {
  return `${entry.Timestamp || 0}|${entry.Killer || 'Unknown'}|${entry.Killed || 'Unknown'}`;
}

function commandLogKey(entry) {
  return `${entry.Timestamp || 0}|${entry.Player || 'Unknown'}|${entry.Command || ''}`;
}

async function postErlcKillLog(guild, entry) {
  const channel = await guild.channels.fetch(ERLC_KILL_LOG_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) {
    console.error(`[ERLC Kill Logs] Log channel ${ERLC_KILL_LOG_CHANNEL_ID} is unavailable in ${guild.name}.`);
    return false;
  }

  const killer = splitErlcPlayer(entry.Killer);
  const victim = splitErlcPlayer(entry.Killed);
  const timestamp = Math.floor(entry.Timestamp || Date.now() / 1000);
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### <:document:1515840428996562946> ER:LC Kill Log\n-# ${guild.name}`
    ))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Killer**\n\`${killer.username}\`${killer.robloxId ? ` · Roblox ID \`${killer.robloxId}\`` : ''}\n\n` +
      `**Player killed**\n\`${victim.username}\`${victim.robloxId ? ` · Roblox ID \`${victim.robloxId}\`` : ''}\n\n` +
      `**Time**\n<t:${timestamp}:F> · <t:${timestamp}:R>`
    ));

  await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
  });
  return true;
}

function generatePunishmentId(type) {
  const prefix = { warning: 'WARN', kick: 'KICK', ban: 'BAN', bolo: 'BOLO' }[type] || 'PUN';
  const rand = Math.floor(Math.random() * 36).toString(36).toUpperCase();
  return `ERLC-${prefix}-${Date.now().toString(36).toUpperCase()}${rand}`;
}

function buildRobloxProfileLink(robloxId) {
  return robloxId ? `https://www.roblox.com/users/${robloxId}/profile` : null;
}

async function sendInGamePm(guild, username, text) {
  const target = String(username || '').trim();
  if (!target) return false;
  const message = String(text || '').replace(/[\r\n]+/g, ' ').slice(0, 175);
  try {
    await erlc.sendCommand(guild.id, `:pm ${target} ${message}`);
    return true;
  } catch (err) {
    console.error(`[ERLC PM] Could not message ${target}:`, err.message);
    return false;
  }
}

function punishmentTypeLabel(type) {
  return ({ warning: 'Warning', kick: 'Kick', ban: 'Ban', bolo: 'BOLO' })[type] || 'Punishment';
}

function findOnlinePlayerMatch(targetRaw, onlinePlayers) {
  if (!targetRaw || !onlinePlayers || onlinePlayers.length === 0) return null;
  const lower = targetRaw.toLowerCase();

  const exact = onlinePlayers.find(p => (p.Player || '').split(':')[0]?.toLowerCase() === lower);
  if (exact) return exact;

  if (targetRaw.length < 4) return null;

  const candidates = onlinePlayers.filter(p => (p.Player || '').split(':')[0]?.toLowerCase().startsWith(lower));
  return candidates.length === 1 ? candidates[0] : null;
}

async function resolvePunishmentTarget(targetRaw, onlinePlayers) {
  const normalizedTarget = String(targetRaw || '').trim();
  if (/^\d+$/.test(normalizedTarget)) {
    const onlineIdMatch = (onlinePlayers || []).find(player =>
      String(player.Player || '').split(':')[1] === normalizedTarget
    );
    if (onlineIdMatch) {
      const [name, id] = onlineIdMatch.Player.split(':');
      return { id, name };
    }
    return await erlc.resolveRobloxId(normalizedTarget).catch(() => null);
  }

  const onlineMatch = findOnlinePlayerMatch(normalizedTarget, onlinePlayers);
  if (onlineMatch) {
    const [name, id] = onlineMatch.Player.split(':');
    return { id, name };
  }
  return await erlc.resolveRobloxUsername(normalizedTarget).catch(() => null);
}

// Website appeals page (ER:LC ban appeals live there too). DASHBOARD_URL
// on the bot wins; empty string = no link in the DM text.
function erlcAppealUrl() {
  const dashboardBase = (process.env.DASHBOARD_URL || '').replace(/\/+$/, '');
  return dashboardBase ? `${dashboardBase}/appeals` : '';
}
async function dmLinkedDiscordAccount(client, robloxId, { title, body }) {
  if (!robloxId) return;
  const record = await Verification.findOne({ robloxId }).catch(() => null);
  if (!record) return;
  const user = await client.users.fetch(record.discordId).catch(() => null);
  if (!user) return;

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}\n${body}`));

  await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
}

async function postToUniversalLog(guild, doc) {
  // Central Website Logs entry first - independent of the Discord channel.
  writeWebLog({
    actorId: doc.loggedByDiscordId || null, actorName: doc.loggedByUsername || null,
    action: `erlc.punishment.${doc.type || 'record'}`, targetType: 'erlc_record', targetId: doc.punishmentId || null,
    meta: { robloxUsername: doc.robloxUsername || null, reason: doc.reason || null, type: doc.type || null },
  }).catch(() => null);
  const channel = await guild.channels.fetch(ERLC_MOD_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;

  const profileLink = buildRobloxProfileLink(doc.robloxId);
  const timestamp = Math.floor(new Date(doc.timestamp || doc.createdAt || Date.now()).getTime() / 1000);
  const status = doc.type === 'bolo' ? 'Pending management approval' : 'Active record';

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <:document:1515840428996562946> ER:LC Moderation Record\n` +
        `-# ${punishmentTypeLabel(doc.type)} · ${status}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Case ID**\n\`${doc.punishmentId}\`\n\n` +
        `**Player**\n${profileLink ? `[${doc.robloxUsername}](${profileLink})` : `\`${doc.robloxUsername}\` (Roblox ID unresolved)`}` +
        `${doc.robloxId ? ` · ID \`${doc.robloxId}\`` : ''}\n\n` +
        `**Issued by**\n\`${doc.loggedByUsername}\`${doc.loggedById ? ` · Roblox ID \`${doc.loggedById}\`` : ''}\n\n` +
        `**Reason**\n> ${doc.reason || 'No reason provided'}\n\n` +
        `**Logged**\n<t:${timestamp}:F> · <t:${timestamp}:R>`
      )
    );

  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 })
    .catch(err => console.error('ERLC universal log send fault:', err.message));
}

async function postBoloForApproval(client, guild, doc) {
  const channel = await guild.channels.fetch(BOLO_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;

  const profileLink = buildRobloxProfileLink(doc.robloxId);

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### <:hazard:1516053028258451456> BOLO Review Required\n-# ER:LC · Management approval`)
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Case ID**\n\`${doc.punishmentId}\`\n\n` +
        `**Player**\n${profileLink ? `[${doc.robloxUsername}](${profileLink})` : `\`${doc.robloxUsername}\` (Roblox ID unresolved)`}` +
        `${doc.robloxId ? ` · ID \`${doc.robloxId}\`` : ''}\n\n` +
        `**Submitted by**\n\`${doc.loggedByUsername}\`\n\n` +
        `**Reason**\n> ${doc.reason || 'No reason provided'}\n\n` +
        `Only <@&${BOLO_APPROVER_ROLE_ID}> may approve or deny this case.`
      )
    );

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`erlc_bolo_approve_${doc.punishmentId}`).setLabel('Approve BOLO').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`erlc_bolo_deny_${doc.punishmentId}`).setLabel('Deny BOLO').setStyle(ButtonStyle.Danger)
  );
  container.addActionRowComponents(actionRow);

  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } })
    .catch(err => console.error('ERLC bolo post fault:', err.message));

  await dmLinkedDiscordAccount(client, doc.loggedById, {
    title: 'BOLO Submitted',
    body: `Your BOLO on **${doc.robloxUsername}** has been submitted and is pending staff approval.\n\n**Reason:** ${doc.reason}`
  });
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function canLogBans(guild, discordId) {
  if (!discordId) return false;
  const member = await guild.members.fetch(discordId).catch(() => null);
  if (!member) return false;
  return member.roles.cache.has(BOLO_APPROVER_ROLE_ID) || member.permissions.has(PermissionFlagsBits.Administrator) || member.id === guild.ownerId;
}

async function canLogBansByRobloxId(guild, robloxId) {
  if (!robloxId) return false;
  const record = await Verification.findOne({ robloxId }).catch(() => null);
  if (!record) return false;
  return canLogBans(guild, record.discordId);
}

async function createPunishment(client, guild, { type, targetRaw, reason, loggedByUsername, loggedById, onlinePlayers = [], skipBanPermissionCheck = false, executeInGameAction = false }) {
  const resolved = await resolvePunishmentTarget(targetRaw, onlinePlayers);
  const robloxUsername = resolved?.name || targetRaw;
  const robloxId = resolved?.id || null;

  if (type === 'ban' && !skipBanPermissionCheck) {
    const authorized = await canLogBansByRobloxId(guild, loggedById);
    if (!authorized) {
      console.log(`[ERLC] Unauthorized ban logging blocked - ${loggedByUsername}:${loggedById} is not linked to an account with ban-logging permission.`);

      await erlc.sendCommand(guild.id, `:pm ${loggedByUsername} Staff notice: you need approver permission to log bans, so nothing was recorded. Please ask a High Rank.`).catch(() => null);
      await dmLinkedDiscordAccount(client, loggedById, {
        title: 'Ban Not Logged - Missing Permission',
        body: `You ran \`:ban ${robloxUsername}\` in-game, but only <@&${BOLO_APPROVER_ROLE_ID}> (or an Administrator) can log bans. This was **not** recorded as an official punishment.`
      });

      const flagChannel = await guild.channels.fetch(ERLC_MOD_LOG_CHANNEL_ID).catch(() => null);
      if (flagChannel) {
        const flagContainer = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `### <:hazard:1516053028258451456> Unauthorized Ban Command - Needs Review\n` +
              `> **Player:** ${robloxUsername}${buildRobloxProfileLink(robloxId) ? ` ([Profile](${buildRobloxProfileLink(robloxId)}))` : ''}\n` +
              `> **Command Run By:** ${loggedByUsername} (not authorized to log bans)\n` +
              `> **Reason Given:** ${reason}\n\n` +
              `The in-game ban may have already taken effect. This was not added to the official punishment record - a <@&${BOLO_APPROVER_ROLE_ID}> should verify and manually log it with \`/punishment create\` if legitimate.`
            )
          );
        await flagChannel.send({ components: [flagContainer], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
      }

      return null;
    }
  }

  if (type === 'bolo') {
    const duplicateQuery = robloxId
      ? { guildId: guild.id, type: 'bolo', status: 'pending', robloxId }
      : { guildId: guild.id, type: 'bolo', status: 'pending', robloxUsername: new RegExp(`^${escapeRegex(robloxUsername)}$`, 'i') };

    const existingPending = await ErlcPunishment.findOne(duplicateQuery).catch(() => null);
    if (existingPending) {
      console.log(`[ERLC] Duplicate BOLO blocked for ${robloxUsername} - already pending as ${existingPending.punishmentId}`);

      await erlc.sendCommand(guild.id, `:pm ${loggedByUsername} Staff notice: a BOLO for ${robloxUsername} is already awaiting approval. Ref: ${existingPending.punishmentId}.`).catch(() => null);
      await dmLinkedDiscordAccount(client, loggedById, {
        title: 'Duplicate BOLO Blocked',
        body: `A BOLO for **${robloxUsername}** is already pending approval - ID \`${existingPending.punishmentId}\`, submitted by ${existingPending.loggedByUsername}.\n\nYour new submission was not created to avoid duplicate cases.`
      });

      return null;
    }
  }

  if (executeInGameAction && (type === 'kick' || type === 'ban')) {
    const safeReason = String(reason || 'No reason provided').replace(/[\r\n]+/g, ' ').slice(0, 100);
    // DM the banned player (with the appeal-site link) BEFORE the ban
    // fires, so the notice lands while they can still read it.
    if (type === 'ban') {
      await dmLinkedDiscordAccount(client, robloxId, {
        title: 'You have been banned from the ER:LC server',
        body: `**Reason:** ${safeReason}\n\nIf you believe this ban was a mistake, you can appeal it on our website - choose **ER:LC ban appeal**, enter your Roblox username (${robloxUsername}), and explain what happened. If a High Rank+ approves it, you will be automatically unbanned.${erlcAppealUrl() ? `\n\nAppeal here: ${erlcAppealUrl()}` : ''}`
      }).catch(() => null);
    }
    try {
      await erlc.sendCommand(guild.id, `:${type} ${robloxUsername} ${safeReason}`);
    } catch (err) {
      await sendInGamePm(guild, loggedByUsername,
        `Staff notice: that ${type} could not be completed in-game, so nothing was recorded.`);
      console.error(`[ERLC] Could not apply logged ${type} to ${robloxUsername}:`, err.message);
      return null;
    }
  }

  const doc = await ErlcPunishment.create({
    punishmentId: generatePunishmentId(type),
    guildId: guild.id,
    type,
    robloxUsername,
    robloxId,
    reason,
    loggedByUsername,
    loggedById,
    status: type === 'bolo' ? 'pending' : 'active'
  });

  await postToUniversalLog(guild, doc);
  if (type === 'bolo') await postBoloForApproval(client, guild, doc);

  if (type === 'warning') {
    await sendInGamePm(guild, robloxUsername,
      `Staff notice: a warning was logged for your account. Reason: ${reason || 'No reason provided'}. Please review the server rules.`);
  }
  if (loggedById) {
    const issuerConfirmation = type === 'bolo'
      ? `Logged: BOLO for ${robloxUsername}, awaiting approval. Ref: ${doc.punishmentId}.`
      : `Logged: ${punishmentTypeLabel(type).toLowerCase()} for ${robloxUsername}. Ref: ${doc.punishmentId}.`;
    await sendInGamePm(guild, loggedByUsername, issuerConfirmation);
  }

  if (type === 'warning') {
    await checkWarningEscalation(client, guild, robloxId, robloxUsername);
  }

  return doc;
}

async function checkWarningEscalation(client, guild, robloxId, robloxUsername) {
  if (!robloxId) return;

  const activeWarnings = await ErlcPunishment.countDocuments({
    guildId: guild.id, type: 'warning', robloxId, status: 'active'
  });
  if (activeWarnings !== WARNING_ESCALATION_THRESHOLD) return;

  await sendInGamePm(guild, robloxUsername,
    `Staff notice: ${WARNING_ESCALATION_THRESHOLD} warnings are now on your account, so you will be removed from the server.`);
  try {
    await erlc.sendCommand(guild.id, `:kick ${robloxUsername}`);
  } catch (err) {
    console.error(`[ERLC Escalation] Could not kick ${robloxUsername} after three warnings:`, err.message);
    await sendInGamePm(guild, robloxUsername, 'Staff notice: an automatic removal could not be completed. Please contact staff.');
    return;
  }

  await createPunishment(client, guild, {
    type: 'kick',
    targetRaw: robloxUsername,
    reason: 'User has reached 3 warnings.',
    loggedByUsername: 'AutoMod (3-Warning Escalation)',
    loggedById: null
  });
}

async function handleRejoinCheck(client, guild, joinEntry) {
  const [username, robloxId] = (joinEntry.Player || '').split(':');
  if (!robloxId) return;

  const recentKick = await ErlcPunishment.findOne({
    guildId: guild.id, type: 'kick', robloxId, status: 'active'
  }).sort({ timestamp: -1 });
  if (!recentKick) return;

  const elapsed = Date.now() - recentKick.timestamp.getTime();
  if (elapsed > KICK_REJOIN_WINDOW_MS) return;

  const alreadyBanned = await ErlcPunishment.findOne({
    guildId: guild.id, type: 'ban', robloxId, status: 'active',
    timestamp: { $gte: recentKick.timestamp }
  });
  if (alreadyBanned) return;

  await sendInGamePm(guild, username,
    'Staff notice: rejoining shortly after a removal means your access to this server is now revoked.');
  try {
    await erlc.sendCommand(guild.id, `:ban ${username}`);
  } catch (err) {
    console.error(`[ERLC Rejoin Watchdog] Could not ban ${username}:`, err.message);
    await sendInGamePm(guild, username, 'Staff notice: an automatic access removal could not be completed. Please contact staff.');
    return;
  }

  await createPunishment(client, guild, {
    type: 'ban',
    targetRaw: username,
    reason: `Rejoined within 30 minutes of being kicked (original kick reason: ${recentKick.reason}).`,
    loggedByUsername: 'AutoMod (Rejoin Watchdog)',
    loggedById: null,
    skipBanPermissionCheck: true
  });

  await dmLinkedDiscordAccount(client, robloxId, {
    title: 'You have been banned from the ER:LC server',
    body: `You rejoined the server within 30 minutes of being kicked, which triggers an automatic ban.\n\nOriginal kick reason: ${recentKick.reason}\n\nIf you believe this was a mistake, you can appeal it on our website - choose **ER:LC ban appeal** and enter your Roblox username. If a High Rank+ approves it, you will be automatically unbanned.${erlcAppealUrl() ? `\n\nAppeal here: ${erlcAppealUrl()}` : ''}`
  });
}

async function dispatchParsedCommand(client, guild, { loggedByUsername, loggedById, commandText, onlinePlayers }) {
  const text = (commandText || '').trim();

  let match = text.match(LOG_PUNISH_REGEX);
  if (match) {
    const [, targetRaw, type, reason] = match;
    await createPunishment(client, guild, {
      type: type.toLowerCase(),
      targetRaw,
      reason: reason?.trim() || 'No reason provided',
      loggedByUsername,
      loggedById,
      onlinePlayers,
      executeInGameAction: true
    });
    return true;
  }

  match = text.match(LOG_WARNING_BOLO_REGEX);
  if (match) {
    const [, type, targetRaw, reason] = match;
    await createPunishment(client, guild, { type: type.toLowerCase(), targetRaw, reason, loggedByUsername, loggedById, onlinePlayers });
    return true;
  }

  match = text.match(LOG_TYPE_REGEX);
  if (match) {
    const [, typeRaw, targetRaw, reason] = match;
    const normalizedType = typeRaw.toLowerCase() === 'warn' ? 'warning' : typeRaw.toLowerCase();
    await createPunishment(client, guild, {
      type: normalizedType, targetRaw, reason, loggedByUsername, loggedById, onlinePlayers,
      executeInGameAction: true
    });
    return true;
  }

  match = text.match(KICK_REGEX);
  if (match) {
    const [, targetRaw, reason] = match;
    await createPunishment(client, guild, { type: 'kick', targetRaw, reason: reason || 'No reason provided', loggedByUsername, loggedById, onlinePlayers });
    return true;
  }

  match = text.match(BAN_REGEX);
  if (match) {
    const [, targetRaw, reason] = match;
    await createPunishment(client, guild, { type: 'ban', targetRaw, reason: reason || 'No reason provided', loggedByUsername, loggedById, onlinePlayers });
    return true;
  }

  return false;
}

async function processCommandLogs(client, guild, commandLogs, onlinePlayers, { initialize = false } = {}) {
  const seen = seenCommandLogKeysByGuild.get(guild.id) || new Set();
  if (initialize) {
    for (const entry of commandLogs) {
      if ((Number(entry.Timestamp) || 0) < BOT_STARTED_AT_UNIX) seen.add(commandLogKey(entry));
    }
  }

  const pending = commandLogs
    .filter(entry => !seen.has(commandLogKey(entry)))
    .sort((a, b) => (a.Timestamp || 0) - (b.Timestamp || 0));

  for (const entry of pending) {
    const commandText = String(entry.Command || '').trim();
    const key = commandLogKey(entry);
    if (!/^:log\b/i.test(commandText)) {
      seen.add(key);
      continue;
    }

    const [loggedByUsername, loggedById] = String(entry.Player || '').split(':');
    if (!loggedByUsername || !loggedById || !commandText) {
      seen.add(key);
      continue;
    }

    try {
      const shiftCommand = await shifts.handleInGameShiftCommand(guild, {
        loggedByUsername,
        loggedById,
        commandText
      });
      if (shiftCommand) {
        seen.add(key);
        continue;
      }

      const matched = await dispatchParsedCommand(client, guild, {
        loggedByUsername,
        loggedById,
        commandText,
        onlinePlayers
      });
      if (matched) {
        console.log(`[ERLC API CommandLogs] Processed moderation command from ${loggedByUsername}:${loggedById}: "${commandText}"`);
      }
      seen.add(key);
    } catch (err) {
      console.error(`[ERLC API CommandLogs] Failed to process command from ${loggedByUsername}:${loggedById}:`, err);
    }
  }

  while (seen.size > 5000) seen.delete(seen.values().next().value);
  seenCommandLogKeysByGuild.set(guild.id, seen);
}

function parseWebhookCommand(message) {
  if (!message.webhookId && !message.author?.bot) return null;
  const embeds = message.embeds || [];
  if (!embeds.length) return null;

  const searchableParts = embeds.flatMap(embed => [embed.title, embed.description, ...(embed.fields || []).flatMap(f => [f.name, f.value])])
    .filter(Boolean)
    .map(value => String(value));
  const searchableText = searchableParts.join('\n');

  const playerMatch = searchableText.match(WEBHOOK_PLAYER_REGEX);
  const marker = 'used the command:';
  const markerIndex = searchableText.toLowerCase().indexOf(marker);
  const commandSuffix = markerIndex >= 0 ? searchableText.slice(markerIndex + marker.length) : '';
  const commandText = commandSuffix
    ?.replace(/\r?\n\s*Private Server\s*:.*/i, '')
    .replace(/`/g, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
  if (!playerMatch || !commandText) return null;

  const [, loggedByUsername, loggedById] = playerMatch;
  return { loggedByUsername, loggedById, commandText };
}

async function handleWebhookCommandMessage(client, guild, message) {
  const parsed = parseWebhookCommand(message);
  if (!parsed || !/^:(kick|ban)\b/i.test(parsed.commandText)) return false;
  return dispatchParsedCommand(client, guild, {
    ...parsed,
    onlinePlayers: cachedOnlinePlayersByGuild.get(guild.id) || []
  });
}

async function pollErlcActivity(client, guild) {
  let serverData;
  try {
    serverData = await erlc.getServerInfo(guild.id, { JoinLogs: true, Players: true, KillLogs: true, CommandLogs: true });
  } catch (err) {
    if (!err.notConfigured) {
      console.error(`[ERLC Poll] getServerInfo failed (HTTP ${err.status || '?'}): ${err.message}`);
    }
    return;
  }

  const joinLogs = serverData?.JoinLogs || [];
  const onlinePlayers = serverData?.Players || [];
  const killLogs = serverData?.KillLogs || [];
  const commandLogs = serverData?.CommandLogs || [];
  cachedOnlinePlayersByGuild.set(guild.id, onlinePlayers);
  const currentTeams = playerTeamSnapshot(onlinePlayers);

  try {
    let lastJoinLogTimestamp = lastJoinLogTimestampByGuild.get(guild.id);
    if (lastJoinLogTimestamp === undefined) {
      lastJoinLogTimestamp = joinLogs.reduce((max, j) => Math.max(max, j.Timestamp || 0), 0);
      lastJoinLogTimestampByGuild.set(guild.id, lastJoinLogTimestamp);
      previousPlayerTeamsByGuild.set(guild.id, currentTeams);
      seenKillLogKeysByGuild.set(guild.id, new Set(killLogs.map(killLogKey)));
      await processCommandLogs(client, guild, commandLogs, onlinePlayers, { initialize: true });
      console.log(`[ERLC Poll] Initialized for ${guild.name}. Watching new CommandLogs and joins from timestamp ${lastJoinLogTimestamp}. ${onlinePlayers.length} players currently online.`);
      return;
    }

    const newActivity = joinLogs
      .filter(j => (j.Timestamp || 0) > lastJoinLogTimestamp)
      .sort((a, b) => a.Timestamp - b.Timestamp);

    if (newActivity.length) lastJoinLogTimestampByGuild.set(guild.id, newActivity[newActivity.length - 1].Timestamp);

    for (const entry of newActivity) {
      const [username, robloxId] = String(entry.Player || 'Unknown').split(':');
      await postErlcActivityLog(guild, entry.Join ? ERLC_JOIN_LOG_CHANNEL_ID : ERLC_LEAVE_LOG_CHANNEL_ID, {
        title: entry.Join ? '<:_active:1516101614229000212> ER:LC Player Joined' : '<:_offline:1516101632419561643> ER:LC Player Left',
        player: username,
        robloxId,
        details: entry.Join ? 'Connected to the private server.' : 'Disconnected from the private server.',
        timestamp: entry.Timestamp
      }).catch(err => console.error('[ERLC Activity] Could not post join/leave log:', err.message));
      if (entry.Join) {
        await handleRejoinCheck(client, guild, entry).catch(err => console.error('ERLC rejoin-autoban fault:', err));
      }
    }

    await processCommandLogs(client, guild, commandLogs, onlinePlayers);

    const seenKillLogKeys = seenKillLogKeysByGuild.get(guild.id) || new Set();
    const newKillLogs = killLogs
      .filter(entry => !seenKillLogKeys.has(killLogKey(entry)))
      .sort((a, b) => (a.Timestamp || 0) - (b.Timestamp || 0));
    for (const entry of newKillLogs) {
      try {
        const posted = await postErlcKillLog(guild, entry);
        if (posted) seenKillLogKeys.add(killLogKey(entry));
      } catch (err) {
        console.error('[ERLC Kill Logs] Could not post kill log:', err.message);
      }
    }
    while (seenKillLogKeys.size > 2000) {
      seenKillLogKeys.delete(seenKillLogKeys.values().next().value);
    }
    seenKillLogKeysByGuild.set(guild.id, seenKillLogKeys);

    const previousTeams = previousPlayerTeamsByGuild.get(guild.id) || new Map();
    for (const [key, current] of currentTeams) {
      const previous = previousTeams.get(key);
      if (previous?.team === current.team) continue;
      const details = previous
        ? `**Previous team:** ${previous.team}\n**New team:** ${current.team}`
        : `**Team:** ${current.team}\n**Status:** Newly observed in the server`;
      await postErlcActivityLog(guild, ERLC_TEAM_LOG_CHANNEL_ID, {
        title: previous ? '<:staff:1535976101682090005> ER:LC Team Changed' : '<:members:1509563971190001764> ER:LC Team Joined',
        player: current.username,
        robloxId: current.robloxId,
        details,
        timestamp: Date.now() / 1000
      }).catch(err => console.error('[ERLC Activity] Could not post team log:', err.message));
    }
    previousPlayerTeamsByGuild.set(guild.id, currentTeams);
  } catch (err) {
    console.error('[ERLC Poll] Processing fault:', err.message);
  }
}

async function approveBolo(client, guild, punishmentId, approverDiscordId) {
  const doc = await ErlcPunishment.findOneAndUpdate(
    { punishmentId, guildId: guild.id, type: 'bolo', status: 'pending' },
    { $set: { status: 'processing', discordApproverId: approverDiscordId } },
    { new: true }
  );
  if (!doc) {
    const existing = await ErlcPunishment.findOne({ punishmentId }).catch(() => null);
    return { ok: false, error: existing
      ? `This BOLO was already ${existing.status}${existing.discordApproverId ? ` by <@${existing.discordApproverId}>` : ''} - it can only be decided once.`
      : 'BOLO not found.' };
  }

  const serverInfo = await erlc.getServerInfo(guild.id, { Players: true }).catch(() => null);
  const stillInGame = serverInfo?.Players?.some(p => {
    const [pName, pId] = (p.Player || '').split(':');
    return (doc.robloxId && pId === doc.robloxId) || pName?.toLowerCase() === doc.robloxUsername.toLowerCase();
  });
  if (stillInGame) {
    await sendInGamePm(guild, doc.robloxUsername,
      `Staff notice: a pending report against your account was approved, so your access to this server is now revoked. Reason: ${doc.reason}`);
  }
  try {
    await erlc.sendCommand(guild.id, `:ban ${doc.robloxUsername}`);
  } catch (err) {
    await ErlcPunishment.updateOne(
      { _id: doc._id, status: 'processing' },
      { $set: { status: 'pending', discordApproverId: null } }
    ).catch(() => null);
    return { ok: false, error: `The ER:LC ban command failed; the BOLO remains pending. ${err.message}` };
  }

  doc.status = 'approved';
  doc.discordApproverId = approverDiscordId;
  await doc.save();

  let banDoc = null;
  try {
    banDoc = await ErlcPunishment.create({
      punishmentId: generatePunishmentId('ban'),
      guildId: guild.id,
      type: 'ban',
      robloxUsername: doc.robloxUsername,
      robloxId: doc.robloxId,
      reason: `BOLO approved: ${doc.reason}`,
      loggedByUsername: doc.loggedByUsername,
      loggedById: doc.loggedById,
      status: 'active'
    });
    await postToUniversalLog(guild, banDoc);
  } catch (err) {
    console.error(`[ERLC] Approved BOLO ${punishmentId}, but could not save its ban record:`, err);
  }

  await dmLinkedDiscordAccount(client, doc.robloxId, {
    title: 'You have been banned from the ER:LC server',
    body: `A BOLO against your account was approved by server staff.\n\n**Reason:** ${doc.reason}\n\nIf you believe this ban was a mistake, you can appeal it on our website - choose **ER:LC ban appeal** and enter your Roblox username. If a High Rank+ approves it, you will be automatically unbanned.${erlcAppealUrl() ? `\n\nAppeal here: ${erlcAppealUrl()}` : ''}`
  });

  return { ok: true, doc, banDoc, recordWarning: banDoc ? null : 'The in-game ban succeeded, but its separate ban record could not be saved.' };
}

async function denyBolo(punishmentId, approverDiscordId) {
  const doc = await ErlcPunishment.findOneAndUpdate(
    { punishmentId, type: 'bolo', status: 'pending' },
    { $set: { status: 'denied', discordApproverId: approverDiscordId } },
    { new: true }
  );
  if (!doc) {
    const existing = await ErlcPunishment.findOne({ punishmentId }).catch(() => null);
    return { ok: false, error: existing
      ? `This BOLO was already ${existing.status}${existing.discordApproverId ? ` by <@${existing.discordApproverId}>` : ''} - it can only be decided once.`
      : 'BOLO not found.' };
  }
  return { ok: true, doc };
}

module.exports = {
  pollErlcActivity,
  parseWebhookCommand,
  getCachedOnlinePlayers: (guildId) => cachedOnlinePlayersByGuild.get(guildId) || [],
  approveBolo,
  denyBolo,
  createPunishment,
  canLogBans,
  dmLinkedDiscordAccount,
  buildRobloxProfileLink,
  resolvePunishmentTarget,
  sendInGamePm, // <-- ADDED EXPORT
  BOLO_APPROVER_ROLE_ID,
  ERLC_MOD_LOG_CHANNEL_ID,
  BOLO_LOG_CHANNEL_ID,
  ERLC_COMMAND_LOG_CHANNEL_ID
};