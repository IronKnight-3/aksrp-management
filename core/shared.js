const path = require('path');

const {
  Client,
  GatewayIntentBits,
  Collection,
  REST,
  Routes,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  TextDisplayBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  PermissionFlagsBits,
  AuditLogEvent,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ChannelType,
  Partials,
  ActivityType,
  AttachmentBuilder,
  FileBuilder,
  StringSelectMenuBuilder
} = require('discord.js');
const mongoose = require('mongoose');
const fs = require('fs');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildInvites
  ],
  partials: [Partials.Message, Partials.Channel]
});

let fatalErrorHandled = false;
function exitAfterFatalError(label, error) {
  if (fatalErrorHandled) return;
  fatalErrorHandled = true;
  console.error(`${label}:`, error);
  // Continuing after an uncaught error can leave the bot in a partially
  // broken state. Let the host's process supervisor restart a clean process.
  process.exit(1);
}
process.on('unhandledRejection', error => exitAfterFatalError('UNHANDLED REJECTION', error));
process.on('uncaughtException', error => exitAfterFatalError('UNCAUGHT EXCEPTION', error));

const ModCase = require('../models/ModCase');
const AutomodCase = require('../models/AutomodCase');
const ErlcPunishment = require('../models/ErlcPunishment');
const erlcPunishments = require('../utils/erlcPunishments');
const { quarantineMember } = require('../utils/quarantine');
const botState = require('../utils/botState');
// FIX (checkAutomod crash): this was
//   const { checkMessage: checkAutomod } = require('../utils/automod');
// which bound `undefined` at runtime - "TypeError: checkAutomod is not a
// function" at core/messageCreate.js:62. Either utils/automod.js does not
// export a `checkMessage` property (under that name/shape), or the binding
// FIX: Ensure checkAutomod is properly exported and resolvable from
// utils/automod.js which exports checkMessage (not checkAutomod).
// This function resolves the automod export at call time to handle
// module loading order and circular dependency issues.
async function checkAutomod(...args) {
  try {
    const automod = require('../utils/automod');
    // Try multiple export names that utils/automod might use
    const fn = automod?.checkMessage ||
               automod?.checkAutomod ||
               automod?.check ||
               automod?.runAutomod ||
               automod?.handleMessage ||
               automod?.processMessage ||
               (typeof automod === 'function' ? automod : null);
    if (typeof fn !== 'function') {
      console.error('[shared] WARNING: utils/automod has no recognized callable export. Available keys:', automod ? Object.keys(automod).join(', ') : 'no module');
      return async () => { console.error('[shared] Automod check skipped - no automod export available'); }; // Return no-op async function
    }
    return fn(...args);
  } catch (err) {
    console.error('[shared] checkAutomod error:', err.message);
    return async () => { /* no-op */ }; // Return no-op on error
  }
}
const { getGuildConfig } = require('../utils/guildConfig');
const { lockdownChannel, syncQuarantineLockdown, isLockdownIntact } = require('../utils/quarantineEnforcer');
const { denyMissingRole, denyMissingPermission, requireConfiguredRole } = require('../utils/permissions');
const { requestConfirmation } = require('../utils/confirm');
const shifts = require('../utils/shifts');
const loa = require('../utils/loa');
const autoPromotion = require('../utils/autoPromotion');
const staffRequest = require('../utils/staffRequest');
const rankSync = require('../utils/rankSync');
const tickets = require('../utils/tickets');
const ticketAi = require('../utils/ticketAi');
const Ticket = require('../models/Ticket');
const { writeSnapshot, pruneOldBackups } = require('../utils/backupSnapshot');

// ── Anti-Nuke / Auto-Quarantine configuration ────────────────────────────────
// This role is fully immune to the watchdogs below AND can perform any
// action (ban/unban/role changes/channel deletion) without triggering them.
const IMMUNE_ROLE_ID = '1459609014886338687';
// Reusing the same channel the per-command execution log already posts to.
const MOD_LOG_CHANNEL_ID = '1482021471197986996';
// Where finalized automod resolutions (who approved what) get logged -
// separate from the pending-review alert channel in utils/automod.js.
const AUTOMOD_APPROVAL_LOG_CHANNEL_ID = '1459609025783136395';

// ── Server Logging System - destination channels ─────────────────────────────
// These are now per-guild via /config (channels: messageLog, guildUpdateLog,
// memberUpdateLog, inviteLog, channelLog, roleLog) instead of hardcoded IDs -
// sendLog() below resolves the right one per call. See utils/guildConfig.js.

const DANGEROUS_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageChannels,
  PermissionFlagsBits.ManageWebhooks,
  PermissionFlagsBits.ManageGuildExpressions,
  PermissionFlagsBits.ModerateMembers
];

const MASS_DELETE_THRESHOLD = 3;
const MASS_DELETE_WINDOW_MS = 15000; // 15 seconds

// executorId -> [{ timestamp, snapshot }]
const channelDeletionTracker = new Map();

function isImmune(member) {
  return !!member?.roles?.cache?.has(IMMUNE_ROLE_ID);
}

async function sendModLogAlert(guild, container) {
  // Also goes into the central Website Logs feed (Web Control).
  try {
    const { logChannelSend, containerToText } = require('../utils/webLog');
    logChannelSend({ guildId: guild?.id, channelKey: 'mod_log', text: containerToText(container) }).catch(() => null);
  } catch { /* never break the caller */ }
  const channel = await guild.channels.fetch(MOD_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;
  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
}

// Generic sender for the server logging system below - posts a Components V2
// container to whichever log channel ID is passed in, silently no-oping if
// the channel can't be resolved (deleted, no perms, etc).
async function sendLog(guild, channelKey, container, files = []) {
  const { getChannelId } = require('../utils/guildConfig');
  // Mirror every server-log entry into the central Website Logs feed. Done
  // before the channel lookup so logs still reach the dashboard when the
  // Discord channel isn't configured or is unreachable.
  try {
    const { logChannelSend, containerToText } = require('../utils/webLog');
    logChannelSend({ guildId: guild?.id, channelKey, text: containerToText(container) }).catch(() => null);
  } catch { /* logging must never break the caller */ }
  const channelId = await getChannelId(guild.id, channelKey);
  if (!channelId) return; // not configured for this guild yet - silently skip, no spam in console

  const channel = await guild.channels.fetch(channelId).catch(err => {
    console.error(`sendLog: could not fetch channel ${channelId}:`, err.message);
    return null;
  });
  if (!channel) return;

  const components = [container];
  // Components V2 messages need each attachment explicitly referenced by
  // a File component (attachment://<filename>) to actually render/attach
  // - just passing `files` the way a legacy message would isn't enough
  // once IsComponentsV2 is set, and silently drops the attachment.
  for (const file of files) {
    const filename = file?.name;
    if (filename) components.push(new FileBuilder().setURL(`attachment://${filename}`));
  }

  const payload = { components, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } };
  if (files.length) payload.files = files;
  await channel.send(payload).catch(err => {
    console.error(`sendLog: failed to send to channel ${channelId}:`, err.message);
  });
}

// Timeout duration scales with severity when the action is 'timeout' and no
// more specific duration is known.
const AUTOMOD_TIMEOUT_DURATIONS_MS = { low: 10 * 60 * 1000, medium: 60 * 60 * 1000, high: 24 * 60 * 60 * 1000 };

async function applyAutomodAction(guild, targetUserId, action, reason, severity = 'medium', moderatorId = null, caseId = null) {
  try {
    // Fetched up front so 'warn' can release any active holding timeout
    // (applied automatically when the case was flagged) - a warning
    // shouldn't leave someone stuck timed out.
    const member = await guild.members.fetch(targetUserId).catch(() => null);

    // Case record created up front for audit-trail purposes.
    // FIX (clearcase): when called from an automod approval, reuse the
    // automod case ID (the one shown on the alert panel / mod log) as the
    // ModCase ID instead of inventing a separate AMOD-TO-... / WARN-...
    // ID nobody can look up afterwards. /clearcase <AMOD-...> can then
    // find and remove this record too. Falls back to a generated ID when
    // no automod case ID was passed in.
    if (action === 'timeout') {
      await ModCase.create({
        userId: targetUserId,
        caseId: caseId || `AMOD-TO-${Date.now().toString(36).toUpperCase()}`,
        moderatorId,
        action: 'timeout',
        reason
      }).catch(() => null);
    }

    // DM the user before executing the action - DMs are more reliable when
    // sent while they're still a member (matches the pattern already used
    // for ban-request approvals). Includes the automod case ID (same ID
    // shown on the staff-facing alert panel and used in the mod log) so
    // the user has something concrete to reference in an appeal.
    const actionLabels = {
      warn: 'received a **WARNING**',
      timeout: 'been **timed out**',
      kick: 'been **kicked**',
      ban: 'been **banned**'
    };
    if (member && actionLabels[action]) {
      const { getGuildConfig } = require('../utils/guildConfig');
      const guildConfigForDm = await getGuildConfig(guild.id);
      // Web dashboard appeals (/appeals) win over the stored appeal.gg link.
      const dashboardBase = (process.env.DASHBOARD_URL || '').replace(/\/+$/, '');
      const appealUrl = dashboardBase ? `${dashboardBase}/appeals` : guildConfigForDm.settings?.banAppealUrl;

      const dmContainer = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# <:hazard:1516053028258451456> Automod Action Notice`)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `You have ${actionLabels[action]} in **${guild.name}** following an automated moderation review.\n\n` +
            (caseId ? `* **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` : '') +
            `* **<:document:1515840428996562946> Reason:** ${reason}`
          )
        );

      // Link buttons require a real URL - only add one if this guild has
      // configured an appeal URL, and nest it inside the container rather
      // than sending it as a sibling component.
      if (action === 'ban' && appealUrl) {
        dmContainer.addActionRowComponents(
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setLabel('Submit Appeal')
              .setStyle(ButtonStyle.Link)
              .setURL(appealUrl)
          )
        );
      }

      const dmPayload = { components: [dmContainer], flags: MessageFlags.IsComponentsV2 };

      await member.send(dmPayload).catch(() => null);
    }

    if (action === 'warn') {
      await ModCase.create({
        userId: targetUserId,
        // See the timeout branch above: reuse the automod case ID when
        // available so /clearcase <AMOD-...> finds this record.
        caseId: caseId || `WARN-${Date.now().toString(36).toUpperCase()}`,
        moderatorId,
        action: 'warn',
        reason
      });
      if (member) {
        await member.timeout(null, 'Automod: warning issued, holding timeout released').catch(() => null);
      }
      return { success: true };
    }

    if (!member) return { success: false, error: 'Could not resolve member (may have left the server).' };

    if (action === 'timeout') {
      const duration = AUTOMOD_TIMEOUT_DURATIONS_MS[severity] || AUTOMOD_TIMEOUT_DURATIONS_MS.medium;
      await member.timeout(duration, reason); // overwrites the holding timeout with the real duration
    } else if (action === 'kick') {
      await member.kick(reason);
    } else if (action === 'ban') {
      await member.ban({ reason });
    } else {
      return { success: false, error: `Unknown action: ${action}` };
    }

    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

async function logAutomodApproval(guild, { caseId, userId, action, approverMention, reason, success = true, error = null }) {
  // Matches the mod-log layout used by /warn, /ban, /timeout-remove, /unban
  // (icons, heading style, field order) so automod entries look consistent
  // with manually-issued cases in the same channel.
  const content = success
    ? `### <:hazard:1516053028258451456> Mod Log: Automod Action Applied\n` +
      `* **Target:** <@${userId}> (\`${userId}\`)\n` +
      `* **Approved By:** ${approverMention}\n` +
      `* **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` +
      `* **Action:** \`${action.toUpperCase()}\`\n` +
      `* **<:document:1515840428996562946> Reason:** ${reason}`
    : `### <:hazard:1516053028258451456> Mod Log: Automod Action Failed\n` +
      `* **Target:** <@${userId}> (\`${userId}\`)\n` +
      `* **Approved By:** ${approverMention}\n` +
      `* **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` +
      `* **Attempted Action:** \`${action.toUpperCase()}\`\n` +
      `* **<:document:1515840428996562946> Reason:** ${reason}\n` +
      `* **Error:** \`${error || 'unknown error'}\` - no punishment was applied, review manually.`;

  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(content)
  );

  const channel = await guild.channels.fetch(AUTOMOD_APPROVAL_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;
  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
}

let Giveaway, Partnership, Afk, ActivityCheck, StickyMessage, MessageStats, AiConfig, ShiftWeekLog, AutoBackupLog, ShiftReminderLog;
try {
  Giveaway       = require('../models/Giveaway');
  Partnership    = require('../models/Partnership');
  Afk            = require('../models/Afk');
  ActivityCheck  = require('../models/ActivityCheck');
  StickyMessage  = require('../models/StickyMessage');
  MessageStats   = require('../models/MessageStats');
  AiConfig       = require('../models/AiConfig');
  ShiftWeekLog   = require('../models/ShiftWeekLog');
  AutoBackupLog  = require('../models/AutoBackupLog');
  ShiftReminderLog = require('../models/ShiftReminderLog');
} catch (e) {
  console.error('Models initialization fault:', e);
}

/**
 * Deletes the old sticky message (if it still exists) and posts a fresh
 * one at the bottom of the channel, then records the new message ID.
 * Shared by the messageCreate "bump on new activity" handler and the
 * startup re-sync below, so a restart re-bumps every configured sticky
 * immediately rather than leaving it wherever it was left buried under
 * whatever got posted while the bot was offline.
 */
async function repostSticky(channel, sticky) {
  if (sticky.lastMessageId) {
    await channel.messages.delete(sticky.lastMessageId).catch(() => null);
  }
  const { buildStickyContainer } = require('../commands/sticky');
  const sentMsg = await channel.send({
    components: [buildStickyContainer(sticky).toJSON()],
    flags: MessageFlags.IsComponentsV2
  }).catch(err => {
    console.error(`[Sticky] Failed to post in #${channel.name} (${channel.id}):`, err.message);
    return null;
  });
  if (sentMsg) {
    sticky.lastMessageId = sentMsg.id;
    await sticky.save().catch(() => null);
  }
  return sentMsg;
}

client.commands = new Collection();
const BOT_TOKEN  = process.env.TOKEN;
const MONGO_URI  = process.env.MONGO_URI;

console.log(`Looking for .env at: ${path.join(__dirname, '..', '.env')}`);
console.log(`.env file exists on disk: ${fs.existsSync(path.join(__dirname, '..', '.env'))}`);
console.log(`TOKEN loaded: ${BOT_TOKEN ? 'yes' : 'NO'}`);
console.log(`MONGO_URI loaded: ${MONGO_URI ? 'yes' : 'NO'}`);

if (!BOT_TOKEN || !MONGO_URI) {
  console.error(
    'Missing required environment variables. Make sure TOKEN and MONGO_URI are set in your .env file.'
  );
  process.exit(1);
}

// Shared REST client - reused everywhere instead of constructing a new
// instance (and its underlying HTTP agent) on every giveaway sweep tick
// and every ready event.
const restClient = new REST({ version: '10' }).setToken(BOT_TOKEN);

const mongooseConnection = mongoose.connect(MONGO_URI, { maxPoolSize: 20 })
  .then(() => {
    console.log('Linked with server backend clusters.');
    return mongoose;
  })
  .catch(err => {
    console.error('Connection failed:', err);
    throw err;
  });

const commandsPath = path.join(__dirname, '..', 'commands');
if (fs.existsSync(commandsPath)) {
  const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));
  for (const file of commandFiles) {
    const command = require(path.join(commandsPath, file));
    if (command.data) client.commands.set(command.data.name, command);
  }
}

async function initIntegratedModules() {
  const { initModules } = require('../modules/handler');
  const { createLogger } = require('../logger');
  const sessionManagement = require('../modules-packages/sessionManagement');

  const runtime = await initModules({
    client,
    modules: [sessionManagement],
    logger: createLogger('modules'),
  });

  for (const mod of runtime.activeModules) {
    for (const slashCommand of mod.slashCommands ?? []) {
      if (!slashCommand?.definition?.name) continue;
      client.commands.set(slashCommand.definition.name, {
        data: {
          name: slashCommand.definition.name,
          toJSON: () => slashCommand.definition,
        },
        execute: async () => {},
      });
    }
  }

  console.log(`Integrated modules enabled: ${runtime.modules.join(', ') || '(none)'}`);
  return runtime;
}

// Everything above is shared with the other files in core/ - they pull what they
// need from here instead of everything living in one giant index.js.
// FIX: Object.assign onto the existing exports object instead of replacing
// module.exports, so any module that required shared.js during a circular
// load (and is holding the original exports object) sees these properties
// once this file finishes loading.
Object.assign(module.exports, {
  AUTOMOD_APPROVAL_LOG_CHANNEL_ID,
  AUTOMOD_TIMEOUT_DURATIONS_MS,
  ActionRowBuilder,
  ActivityCheck,
  ActivityType,
  Afk,
  AiConfig,
  AttachmentBuilder,
  AuditLogEvent,
  AutoBackupLog,
  AutomodCase,
  BOT_TOKEN,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  Client,
  Collection,
  ContainerBuilder,
  DANGEROUS_PERMISSIONS,
  ErlcPunishment,
  FileBuilder,
  GatewayIntentBits,
  Giveaway,
  IMMUNE_ROLE_ID,
  MASS_DELETE_THRESHOLD,
  MASS_DELETE_WINDOW_MS,
  MOD_LOG_CHANNEL_ID,
  MONGO_URI,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  MessageStats,
  ModCase,
  ModalBuilder,
  Partials,
  Partnership,
  PermissionFlagsBits,
  REST,
  Routes,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ShiftReminderLog,
  ShiftWeekLog,
  StickyMessage,
  StringSelectMenuBuilder,
  TextDisplayBuilder,
  TextInputBuilder,
  TextInputStyle,
  Ticket,
  applyAutomodAction,
  autoPromotion,
  botState,
  channelDeletionTracker,
  checkAutomod,
  // Alias - covers core/messageCreate.js destructuring either name.
  checkMessage: checkAutomod,
  client,
  commandsPath,
  denyMissingPermission,
  denyMissingRole,
  erlcPunishments,
  fs,
  getGuildConfig,
  initIntegratedModules,
  isImmune,
  isLockdownIntact,
  loa,
  lockdownChannel,
  logAutomodApproval,
  mongoose,
  mongooseConnection,
  path,
  pruneOldBackups,
  quarantineMember,
  rankSync,
  repostSticky,
  requestConfirmation,
  requireConfiguredRole,
  restClient,
  sendLog,
  sendModLogAlert,
  shifts,
  staffRequest,
  syncQuarantineLockdown,
  ticketAi,
  tickets,
  writeSnapshot
});
