// Staff Request system.
//
// Two ways a request goes out, sharing one embed layout and one cooldown:
//   - Manual: /staff-request, gated to the High Rank Role (or higher/owner).
//   - Automatic: index.js polls ER:LC's pending mod-call count every
//     minute (see checkAutoStaffRequest below) and fires one once that
//     count has stayed at 4+ for a full 5 minutes straight — a dip below 4
//     resets that 5-minute clock.
//
// Both paths go through sendStaffRequest, which is where the shared
// 20-minute cooldown lives — "shared" meaning a manual request and an
// automatic one both draw from the same StaffRequest timestamp, not two
// independent limits. The dashboard button enforces the same 20-minute
// universal cooldown server-side against this same history.

const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const StaffRequest = require('../models/StaffRequest');
const erlc = require('./erlc');
const { buildJoinUrl } = erlc;
const { SHIFT_ELIGIBLE_ROLE_ID, ON_DUTY_ROLE_ID } = require('./shifts');
const { HIGH_RANK_ROLE_ID } = require('./ranks');

// Every staff request — manual or automatic — always posts here,
// regardless of which channel /staff-request was run from.
const STAFF_REQUEST_CHANNEL_ID = '1459609024507940975';

const COOLDOWN_MS = 20 * 60 * 1000; // universal: one staff request per 20 min, whoever triggers it
const SUSTAINED_THRESHOLD_CALLS = 4;
const SUSTAINED_DURATION_MS = 5 * 60 * 1000;
const POLL_INTERVAL_MS = 60 * 1000;

// In-memory only (this is a single-server build) — how long the pending
// mod-call count has been continuously >= SUSTAINED_THRESHOLD_CALLS.
// Resets to null the moment it dips below that.
const sustainedSince = new Map(); // guildId -> timestamp | null

async function isOnCooldown(guildId) {
  const last = await StaffRequest.findOne({ guildId }).sort({ timestamp: -1 });
  if (!last) return null;
  const elapsed = Date.now() - last.timestamp.getTime();
  return elapsed < COOLDOWN_MS ? last : null;
}

function buildStaffRequestContainer({ type, initiatorId, playerCount, staffOnDuty, joinKey, timestampUnix }) {
  const header = type === 'manual'
    ? `##  <:hazard:1516053028258451456> Staff Request \n-# CC: <@&${SHIFT_ELIGIBLE_ROLE_ID}> | <@${initiatorId}>\n <@${initiatorId}> has requested Staff to join the <:roblox:1509564878560690356> **ER:LC** server and go on Duty to help with Modcalls and Staff duties.  If you are already in-game you are required to go on-duty otherwise this may lead to infractions. `
    : `##  <:hazard:1516053028258451456>  Automatic Staff Request \n-# CC: <@&${SHIFT_ELIGIBLE_ROLE_ID}> \nOur bot has menitoned that Modcalls are stacking up, so we request you to join in-game and go on duty.  If you are already in-game you are required to go on-duty otherwise this may lead to infractions. `;

  const body =
    `${header}\n\n> ### ERLC Info:\n` +
    `**ER:LC Playercount** \`${playerCount}\`\n` +
    `**Staff On-Duty:** \`${staffOnDuty}\`\n\n` +
    `-# Initiated <t:${timestampUnix}:R>`;

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Quick Join').setURL(buildJoinUrl())
    )
  );

  return container;
}

/**
 * Sends a staff request (manual or automatic) if the shared cooldown
 * allows it — always to STAFF_REQUEST_CHANNEL_ID, regardless of where
 * /staff-request was run from.
 *
 * @returns {Promise<{ok: true, message: object, channel: object} | {ok: false, error: string, retryAt?: Date}>}
 */
async function sendStaffRequest(guild, { type, initiatorId = null }) {
  const blockedBy = await isOnCooldown(guild.id);
  if (blockedBy) {
    return { ok: false, error: 'cooldown', retryAt: new Date(blockedBy.timestamp.getTime() + COOLDOWN_MS) };
  }

  const channel = await guild.channels.fetch(STAFF_REQUEST_CHANNEL_ID).catch(() => null);
  if (!channel) {
    return { ok: false, error: `channel_not_found:${STAFF_REQUEST_CHANNEL_ID}` };
  }

  let playerCount = 'Unknown';
  let joinKey = null;
  try {
    const info = await erlc.getServerInfo(guild.id);
    playerCount = info?.CurrentPlayers ?? 'Unknown';
    joinKey = info?.JoinKey || null;
  } catch (err) {
    // Not fatal — the ping still matters even if we can't show live stats.
    console.error('Failed to fetch ER:LC info for staff request:', err.message);
  }

  // "On-duty" here means our own /shift system, not ER:LC's in-game Staff
  // list — specifically people actively on duty right now (not on break),
  // same role /shift manage's panel toggles. members.fetch() first so
  // onDutyRole.members reflects everyone, not just whoever's already
  // cached — same pattern /shift leaderboard uses.
  await guild.members.fetch().catch(() => null);
  const onDutyRole = guild.roles.cache.get(ON_DUTY_ROLE_ID);
  const staffOnDuty = onDutyRole ? onDutyRole.members.size : 0;

  const container = buildStaffRequestContainer({
    type, initiatorId, playerCount, staffOnDuty, joinKey,
    timestampUnix: Math.floor(Date.now() / 1000)
  });

  const message = await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { roles: [SHIFT_ELIGIBLE_ROLE_ID], users: initiatorId ? [initiatorId] : [] }
  });

  await StaffRequest.create({
    guildId: guild.id,
    type,
    initiatedById: initiatorId,
    playerCount,
    staffOnDuty,
    messageId: message.id,
    channelId: channel.id
  });

  return { ok: true, message, channel };
}

/**
 * Called every POLL_INTERVAL_MS from index.js for each guild with an
 * ER:LC API key configured. Tracks how long the pending mod-call count has
 * been continuously at/above SUSTAINED_THRESHOLD_CALLS; once that's held
 * for SUSTAINED_DURATION_MS, attempts an automatic staff request. The
 * shared cooldown inside sendStaffRequest is what actually throttles
 * repeat fires while the backlog stays high — this function doesn't need
 * its own separate "already fired recently" tracking beyond that.
 */
async function checkAutoStaffRequest(guild) {
  let pendingCalls;
  try {
    pendingCalls = await erlc.getPendingModCallCount(guild.id);
  } catch (err) {
    if (!err.notConfigured) console.error(`Failed to poll ER:LC mod calls for ${guild.id}:`, err.message);
    return;
  }

  if (pendingCalls < SUSTAINED_THRESHOLD_CALLS) {
    sustainedSince.delete(guild.id);
    return;
  }

  const since = sustainedSince.get(guild.id);
  if (!since) {
    sustainedSince.set(guild.id, Date.now());
    return;
  }

  if (Date.now() - since < SUSTAINED_DURATION_MS) return;

  await sendStaffRequest(guild, { type: 'automatic' }).catch(err => {
    console.error('[Staff Request] Automatic send failed:', err);
  });
}

module.exports = {
  sendStaffRequest,
  checkAutoStaffRequest,
  isOnCooldown,
  COOLDOWN_MS,
  SUSTAINED_THRESHOLD_CALLS,
  SUSTAINED_DURATION_MS,
  POLL_INTERVAL_MS,
  STAFF_REQUEST_CHANNEL_ID,
  STAFF_REQUEST_ROLE_ID: HIGH_RANK_ROLE_ID
};
