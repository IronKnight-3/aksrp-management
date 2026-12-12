// Leave of Absence system.
//
// Staff request an LOA with a reason + duration (minimum 7 days). Vague or
// too-short reasons ("School", "Busy") are auto-rejected before a reviewer
// ever sees them — this is a deterministic heuristic (length + a blocklist
// of common one-word non-answers), not an AI classifier, since the bot has
// no LLM API wired up anywhere else in the codebase to reuse.
//
// Anything that clears the heuristic gets posted to the LOA channel pinging
// the reviewer role, with Approve/Deny buttons. The window (start/end) is
// fixed at request time — not at approval time — so what the requester sees
// in their DM always matches what the reviewer approved.

const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const LeaveOfAbsence = require('../models/LeaveOfAbsence');

const LOA_REQUEST_CHANNEL_ID = '1482053386793648209';
const LOA_REVIEWER_ROLE_ID = '1482035269480747250'; // same tier as /application's reviewer gate
const LOA_ROLE_ID = '1459609014852784442'; // assigned for the duration of an approved LOA
const MIN_LOA_DAYS = 7;
const LOA_EMOJI = '<:clock_var_2:1515840425628270653>';

const MIN_REASON_LENGTH = 20;
const MIN_REASON_WORDS = 4;
// Exact-match (after trim/lowercase/punctuation-strip) vague reasons that
// get auto-rejected regardless of length — catches "School." or "School!"
// without false-flagging a genuinely detailed reason that merely mentions
// one of these words.
const VAGUE_REASON_BLOCKLIST = new Set([
  'school', 'work', 'busy', 'personal', 'personal reasons', 'family',
  'sick', 'vacation', 'stuff', 'reasons', 'tired', 'none', 'n/a', 'na',
  'idk', 'other', 'things', 'life', 'busy irl', 'irl', 'irl stuff',
  'no reason', 'because', 'just because', 'family stuff', 'family issues'
]);

function stripPunctuation(str) {
  return str.trim().toLowerCase().replace(/[.,!?;:'"]+$/g, '').trim();
}

/**
 * Returns a rejection reason string if the LOA reason should be
 * auto-rejected, or null if it clears the heuristic.
 */
function checkReasonQuality(reason) {
  const trimmed = (reason || '').trim();
  const normalized = stripPunctuation(trimmed);
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;

  if (VAGUE_REASON_BLOCKLIST.has(normalized)) {
    return `"${trimmed}" isn't specific enough on its own — give a bit more detail about why you need the time off.`;
  }
  if (trimmed.length < MIN_REASON_LENGTH || wordCount < MIN_REASON_WORDS) {
    return `Your reason is too short (${wordCount} word${wordCount === 1 ? '' : 's'}) — please explain a bit further.`;
  }
  return null;
}

function formatTimestamp(date) {
  const unix = Math.floor(date.getTime() / 1000);
  return `<t:${unix}:F> (<t:${unix}:R>)`;
}

/**
 * True if this user currently has an approved LOA covering right now.
 * Used to gate the /shift manage panel's Go On-Duty button (and the
 * in-game :log shift start command) and to exclude them from the weekly
 * quota summary.
 */
async function isOnApprovedLOA(guildId, discordId) {
  const now = new Date();
  const loa = await LeaveOfAbsence.findOne({
    guildId, discordId, status: 'approved',
    startsAt: { $lte: now }, endsAt: { $gte: now }
  });
  return !!loa;
}

/**
 * True if any part of [weekStart, weekEnd) overlaps an approved LOA for
 * this user — used by the weekly quota summary so someone isn't dinged for
 * a week they were only partially covered for.
 */
async function hasApprovedLOAOverlappingWeek(guildId, discordId, weekStart, weekEnd) {
  const loa = await LeaveOfAbsence.findOne({
    guildId, discordId, status: 'approved',
    startsAt: { $lt: weekEnd }, endsAt: { $gt: weekStart }
  });
  return !!loa;
}

function buildRequestContainer(loa) {
  return new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### ${LOA_EMOJI} Leave of Absence Request`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> **Staff Member:** <@${loa.discordId}>\n` +
        `> **Duration:** ${loa.days} day${loa.days === 1 ? '' : 's'}\n` +
        `> **Starts:** ${formatTimestamp(loa.startsAt)}\n` +
        `> **Ends:** ${formatTimestamp(loa.endsAt)}\n` +
        `> **Reason:** ${loa.reason}`
      )
    );
}

/**
 * Creates and posts an LOA request. Returns { ok, error } or { ok, loa }.
 * Rejects (without creating a DB record) if the reason fails the quality
 * heuristic, if days < MIN_LOA_DAYS, or if the requester already has a
 * pending or currently-approved LOA.
 */
/**
 * Mongo filter for "this person's currently relevant LOA" — pending
 * (always relevant), or approved AND not yet past its end date. An
 * approved LOA that already ended (naturally, or via End Early) should
 * stop showing up as "current" even though its status field is still
 * 'approved' — status only changes for denial/cancellation, not for
 * reaching/being pushed past its own end date.
 */
function currentLoaFilter(guildId, discordId) {
  return {
    guildId, discordId,
    $or: [
      { status: 'pending' },
      { status: 'approved', endsAt: { $gte: new Date() } }
    ]
  };
}

async function submitRequest(client, guild, { discordId, reason, days }) {
  if (!Number.isInteger(days) || days < MIN_LOA_DAYS) {
    return { ok: false, error: `LOA requests must be for at least ${MIN_LOA_DAYS} days.` };
  }

  const qualityIssue = checkReasonQuality(reason);
  if (qualityIssue) {
    return { ok: false, error: qualityIssue };
  }

  const existing = await LeaveOfAbsence.findOne(currentLoaFilter(guild.id, discordId));
  if (existing) {
    return {
      ok: false,
      error: existing.status === 'pending'
        ? 'You already have a pending LOA request awaiting review.'
        : `You already have an active LOA until ${formatTimestamp(existing.endsAt)}.`
    };
  }

  const startsAt = new Date();
  const endsAt = new Date(startsAt.getTime() + days * 24 * 60 * 60 * 1000);

  const loa = await LeaveOfAbsence.create({
    guildId: guild.id, discordId, reason: reason.trim(), days, startsAt, endsAt
  });

  const channel = await guild.channels.fetch(LOA_REQUEST_CHANNEL_ID).catch(err => {
    console.error('Failed to fetch LOA request channel:', err);
    return null;
  });

  if (channel) {
    const container = buildRequestContainer(loa);
    const actionRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`loa_approve_${loa._id}`).setLabel('Approve').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`loa_deny_${loa._id}`).setLabel('Deny').setStyle(ButtonStyle.Danger)
    );
    container.addActionRowComponents(actionRow);

    const sent = await channel.send({
      components: [new TextDisplayBuilder().setContent(`<@&${LOA_REVIEWER_ROLE_ID}>`), container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { roles: [LOA_REVIEWER_ROLE_ID] }
    }).catch(err => {
      console.error('Failed to post LOA request:', err);
      return null;
    });

    if (sent) {
      loa.requestChannelId = channel.id;
      loa.requestMessageId = sent.id;
      await loa.save();
    }
  } else {
    console.error(`LOA request channel ${LOA_REQUEST_CHANNEL_ID} could not be fetched — request ${loa._id} was saved but not posted.`);
  }

  const user = await client.users.fetch(discordId).catch(() => null);
  if (user) {
    const dmContainer = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `# ${LOA_EMOJI} LOA Request Submitted\n` +
        `Your Leave of Absence request has been submitted and is pending review.\n\n` +
        `> **Duration:** ${loa.days} day${loa.days === 1 ? '' : 's'}\n` +
        `> **Starts:** ${formatTimestamp(loa.startsAt)}\n` +
        `> **Ends:** ${formatTimestamp(loa.endsAt)}\n` +
        `> **Reason:** ${loa.reason}`
      ));
    await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(err => {
      console.error(`Failed to DM LOA requester ${discordId} their submission confirmation:`, err.message);
    });
  }

  return { ok: true, loa };
}

async function updateRequestMessage(guild, loa, resultLabel, accentColor) {
  if (!loa.requestChannelId || !loa.requestMessageId) return;
  const channel = await guild.channels.fetch(loa.requestChannelId).catch(() => null);
  if (!channel) return;

  const container = buildRequestContainer(loa)
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# **${resultLabel}** by <@${loa.reviewerId}>${loa.denyReason ? ` — ${loa.denyReason}` : ''}`
    ));

  await channel.messages.edit(loa.requestMessageId, {
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
  }).catch(err => console.error('Failed to update LOA request message:', err));
}

async function approveRequest(client, guild, loaId, reviewerId) {
  const loa = await LeaveOfAbsence.findById(loaId).catch(() => null);
  if (!loa) return { ok: false, error: 'LOA request not found.' };
  if (loa.status !== 'pending') return { ok: false, error: `This request has already been ${loa.status}.` };

  loa.status = 'approved';
  loa.reviewerId = reviewerId;
  loa.reviewedAt = new Date();
  await loa.save();

  const approvedMember = await guild.members.fetch(loa.discordId).catch(() => null);
  if (approvedMember) {
    await approvedMember.roles.add(LOA_ROLE_ID, 'Approved LOA').catch(err => {
      console.error(`Failed to assign LOA role to ${loa.discordId}:`, err.message);
    });
  } else {
    console.log(`[LOA] Approved LOA for ${loa.discordId}, but they aren't currently a guild member — role not assigned.`);
  }

  await updateRequestMessage(guild, loa, 'Approved', 0x57F287);

  const user = await client.users.fetch(loa.discordId).catch(() => null);
  if (user) {
    const dmContainer = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `# <a:checkmark:1482036290022015014> LOA Approved\n` +
        `Your Leave of Absence has been approved by <@${reviewerId}>.\n\n` +
        `> **Starts:** ${formatTimestamp(loa.startsAt)}\n` +
        `> **Ends:** ${formatTimestamp(loa.endsAt)}\n\n` +
        `You're exempt from shift quota and can't clock into a shift while this is active.`
      ));
    await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(err => {
      console.error(`Failed to DM LOA approval to ${loa.discordId}:`, err.message);
    });
  }

  return { ok: true, loa };
}

async function denyRequest(client, guild, loaId, reviewerId, denyReason) {
  const loa = await LeaveOfAbsence.findById(loaId).catch(() => null);
  if (!loa) return { ok: false, error: 'LOA request not found.' };
  if (loa.status !== 'pending') return { ok: false, error: `This request has already been ${loa.status}.` };

  loa.status = 'denied';
  loa.reviewerId = reviewerId;
  loa.reviewedAt = new Date();
  loa.denyReason = denyReason || null;
  await loa.save();

  await updateRequestMessage(guild, loa, 'Denied', 0xED4245);

  const user = await client.users.fetch(loa.discordId).catch(() => null);
  if (user) {
    const dmContainer = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `# <a:xmark:1482372774684000306> LOA Denied\n` +
        `Your Leave of Absence request was denied by <@${reviewerId}>.` +
        (denyReason ? `\n\n> **Reason:** ${denyReason}` : '')
      ));
    await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(err => {
      console.error(`Failed to DM LOA denial to ${loa.discordId}:`, err.message);
    });
  }

  return { ok: true, loa };
}

async function cancelRequest(guild, loaId, discordId) {
  const record = await LeaveOfAbsence.findById(loaId).catch(() => null);
  if (!record || record.discordId !== discordId) return { ok: false, error: 'That LOA request could not be found.' };
  if (record.status !== 'pending') return { ok: false, error: `This request has already been ${record.status}.` };

  record.status = 'cancelled';
  await record.save();
  await updateRequestMessage(guild, record, 'Cancelled by requester', 0x99AAB5);

  return { ok: true, loa: record };
}

async function endEarly(guild, loaId, discordId) {
  const record = await LeaveOfAbsence.findById(loaId).catch(() => null);
  if (!record || record.discordId !== discordId) return { ok: false, error: 'That LOA could not be found.' };
  if (record.status !== 'approved') return { ok: false, error: 'This LOA is not currently active.' };

  // Log WHO ended it: the stack's 3rd line is whatever called endEarly (the
  // End LOA Early button, a termination, ...), so an unexpected early end can
  // be traced from the console.
  const caller = (new Error().stack.split('\n')[2] || 'unknown caller').trim();
  console.log(`[LOA] Ending LOA ${loaId} for ${discordId} early (was due to end ${record.endsAt.toISOString()}) — called from: ${caller}`);

  record.endsAt = new Date();
  await record.save();

  const member = await guild.members.fetch(discordId).catch(() => null);
  if (member) {
    await member.roles.remove(LOA_ROLE_ID, 'LOA ended early').catch(err => {
      console.error(`Failed to remove LOA role from ${discordId} after ending early:`, err.message);
    });
  }

  return { ok: true, loa: record };
}

/**
 * Builds the /loa manage control panel — current LOA status plus buttons
 * for whatever action applies (request / cancel pending / end early).
 */
async function buildManagePanel(guild, discordId) {
  const current = await LeaveOfAbsence.findOne(currentLoaFilter(guild.id, discordId)).sort({ requestedAt: -1 });

  let statusLine = 'No active or pending LOA.';
  if (current) {
    statusLine = current.status === 'approved'
      ? `Approved — ${formatTimestamp(current.startsAt)} through ${formatTimestamp(current.endsAt)}`
      : `Pending review (requested ${formatTimestamp(current.requestedAt)})`;
  }

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### ${LOA_EMOJI} LOA Manager\n> **Status:** ${statusLine}` +
      (current ? `\n> **Duration:** ${current.days} day${current.days === 1 ? '' : 's'}\n> **Reason:** ${current.reason}` : '')
    ));

  const idSuffix = `${discordId}_${current?._id || 'none'}`;
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`loa_manage_request_${discordId}`).setLabel('Request LOA').setStyle(ButtonStyle.Primary).setDisabled(!!current),
      new ButtonBuilder().setCustomId(`loa_manage_cancel_${idSuffix}`).setLabel('Cancel Request').setStyle(ButtonStyle.Danger).setDisabled(!current || current.status !== 'pending'),
      new ButtonBuilder().setCustomId(`loa_manage_endearly_${idSuffix}`).setLabel('End LOA Early').setStyle(ButtonStyle.Secondary).setDisabled(!current || current.status !== 'approved')
    )
  );

  return { components: [container] };
}

/**
 * Finds approved LOAs that have naturally reached their end date (still
 * status 'approved' — nothing changes status on expiry, see
 * currentLoaFilter's comment) and removes the LOA role + sends a
 * welcome-back DM. Call this periodically; it's idempotent since a member
 * who already lost the role is just a no-op `roles.remove` call.
 *
 * Old approved LOAs stay 'approved' forever, so someone with a past LOA AND
 * a current one has an "expired" record in the list too. They are skipped
 * here — otherwise the sweep would strip the LOA role (and send "Welcome
 * Back") from a brand-new LOA minutes after it was approved.
 */
async function sweepExpiredLOAs(client, guild) {
  const now = new Date();
  const expired = await LeaveOfAbsence.find({
    guildId: guild.id, status: 'approved', endsAt: { $lt: now }
  });

  const welcomedBack = new Set();
  for (const record of expired) {
    // One Welcome Back per person per sweep, no matter how many stale
    // expired records they have accumulated.
    if (welcomedBack.has(record.discordId)) continue;
    // Still covered by ANY other approved LOA that hasn't ended (even a
    // future-dated one — the role on the member belongs to that LOA, not
    // to this expired record)? Then this old record is irrelevant.
    const stillCovered = await LeaveOfAbsence.findOne({
      guildId: guild.id, discordId: record.discordId, status: 'approved',
      endsAt: { $gte: now }, _id: { $ne: record._id },
    }).catch(() => null);
    if (stillCovered || await isOnApprovedLOA(guild.id, record.discordId)) continue;

    const member = await guild.members.fetch(record.discordId).catch(() => null);
    if (member?.roles.cache.has(LOA_ROLE_ID)) {
      console.log(`[LOA] LOA ${record._id} for ${record.discordId} reached its end date (${record.endsAt.toISOString()}) — removing LOA role.`);
      await member.roles.remove(LOA_ROLE_ID, 'LOA period ended').catch(err => {
        console.error(`Failed to remove expired LOA role from ${record.discordId}:`, err.message);
      });

      const user = await client.users.fetch(record.discordId).catch(() => null);
      if (user) {
        const dmContainer = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `# ${LOA_EMOJI} Welcome Back\nYour Leave of Absence has ended. Quota tracking resumes as normal.`
          ));
        await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        welcomedBack.add(record.discordId);
      }
    }
  }
}

// DMs staff whose approved LOA ends within 24h (once per LOA —
// reminderSentAt guards re-sends on the 10-minute sweep). LOAs auto-end
// via sweepExpiredLOAs, so there are no overdue returns to chase; this
// is purely a heads-up the day before quota tracking resumes.
async function remindEndingSoonLOAs(client, guild) {
  const now = new Date();
  const soon = new Date(now.getTime() + 24 * 3600e3);
  const ending = await LeaveOfAbsence.find({
    guildId: guild.id, status: 'approved', endsAt: { $gte: now, $lte: soon }, reminderSentAt: null,
  }).catch(() => []);
  for (const record of ending || []) {
    // Covered by a later approved LOA already? Then this ending is moot.
    const coveredLonger = await LeaveOfAbsence.findOne({
      guildId: guild.id, discordId: record.discordId, status: 'approved',
      endsAt: { $gt: record.endsAt }, _id: { $ne: record._id },
    }).catch(() => null);
    if (coveredLonger) continue;
    const user = await client.users.fetch(record.discordId).catch(() => null);
    if (user) {
      const endTs = Math.floor(new Date(record.endsAt).getTime() / 1000);
      const dmContainer = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `# ${LOA_EMOJI} LOA ending soon\nYour Leave of Absence ends <t:${endTs}:F> (<t:${endTs}:R>). Quota tracking resumes automatically after it ends — no action needed unless you want to return early.`
        ));
      await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    }
    record.reminderSentAt = new Date();
    await record.save().catch(() => null);
  }
}

module.exports = {
  submitRequest,
  approveRequest,
  denyRequest,
  cancelRequest,
  endEarly,
  buildManagePanel,
  isOnApprovedLOA,
  hasApprovedLOAOverlappingWeek,
  currentLoaFilter,
  sweepExpiredLOAs,
  remindEndingSoonLOAs,
  formatTimestamp,
  LOA_REQUEST_CHANNEL_ID,
  LOA_REVIEWER_ROLE_ID,
  LOA_ROLE_ID,
  MIN_LOA_DAYS,
  LOA_EMOJI
};