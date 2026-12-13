const {
  ActionRowBuilder, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ThumbnailBuilder,
  ButtonBuilder, ButtonStyle, MessageFlags, AttachmentBuilder
} = require('discord.js');

const StaffInfraction = require('../models/StaffInfraction');
const { getRank, computeRevertedRoleIds } = require('./ranks');
const StaffBlacklist = require('../models/StaffBlacklist');
const InfractionCounter = require('../models/InfractionCounter');
const Verification = require('../models/Verification');
const StaffQuotaStreak = require('../models/StaffQuotaStreak');
const LeaveOfAbsence = require('../models/LeaveOfAbsence');
const {
  RANKS_BY_ID, ALL_MANAGED_ROLE_IDS, HIGH_RANK_ROLE_ID, PROMOTABLE_STAFF_ROLE_ID,
  HIGH_RANK_THRESHOLD_INDEX, TEAM_TAGS, getMemberSeniority
} = require('./ranks');
const shifts = require('./shifts');
const { ON_DUTY_ROLE_ID, ON_BREAK_ROLE_ID } = require('./shiftConstants'); // leaf: safe at load time despite shifts<->infractions cycle
const loa = require('./loa');
const rankSync = require('./rankSync');
const tickets = require('./tickets');

const INFRACTION_CHANNEL_ID = '1459609024805732369';
const INFRACTION_LOG_CHANNEL_ID = '1459609025783136391';
const BLACKLIST_ROLE_ID = '1459609014840328384';
const MANAGEMENT_TEAM_ROLE_ID = '1482035269480747250';
const TERMINATION_APPROVAL_CHANNEL_ID = '1573316759014871131';

let TOP_BANNER_URL = process.env.INFRACTION_BANNER_TOP_URL || 'https://i.ibb.co/DfV8HZby/Arkansas-infraction.png';
let BOTTOM_BANNER_URL = process.env.INFRACTION_BANNER_BOTTOM_URL || 'https://i.ibb.co/m5zMgn6K/Arkansas-footer.png';

// Signed CDN attachment URLs expire; a dead banner URL makes Discord reject
// the ENTIRE infraction message. HEAD/GET-check hourly (cached) and drop dead
// galleries instead of losing the post. Env overrides restore fresh URLs.
// Last resort: scan the original upload channel for the attachment files
// and reuse their fresh URLs (old messages still render in Discord).
let _bannerCheckedAt = 0;
async function _bannerUsable(url) {
  if (!url) return false;
  try { const r = await fetch(url, { headers: { Range: 'bytes=0-0' } }); return r.ok; } catch { return false; }
}
async function _findBannerInChannel(guild, filename) {
  try {
    const chId = process.env.DISCORD_BANNER_CHANNEL_ID || '1459609025254527205';
    const channel = await guild.channels.fetch(chId).catch(() => null);
    if (!channel?.isTextBased()) return null;
    const msgs = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!msgs) return null;
    for (const m of msgs.values()) {
      const att = m.attachments?.find(x => x.name === filename);
      if (att) return att.url;
    }
  } catch {}
  return null;
}
async function refreshInfractionBanners(guild) {
  if (_bannerCheckedAt && Date.now() - _bannerCheckedAt < 3600e3) return;
  _bannerCheckedAt = Date.now();
  if (!(await _bannerUsable(TOP_BANNER_URL)) && guild) TOP_BANNER_URL = await _findBannerInChannel(guild, 'Arkansas-infraction.png').catch(() => null);
  if (!(await _bannerUsable(BOTTOM_BANNER_URL)) && guild) BOTTOM_BANNER_URL = await _findBannerInChannel(guild, 'Arkansas-footer.png').catch(() => null);
  const topOk = await _bannerUsable(TOP_BANNER_URL), bottomOk = await _bannerUsable(BOTTOM_BANNER_URL);
  if (!topOk) TOP_BANNER_URL = null;
  if (!bottomOk) BOTTOM_BANNER_URL = null;
  if (!topOk || !bottomOk) console.error('[Infractions] banner images unavailable (top=%s bottom=%s) - posting without banners. Re-upload them to the banner channel or set INFRACTION_BANNER_TOP_URL/_BOTTOM env.', topOk, bottomOk);
}

const MAX_ACTIVE_WARNINGS = 2;
const STRIKE_SUSPENSIONS = { 3: 3 * 24 * 60 * 60 * 1000, 4: 5 * 24 * 60 * 60 * 1000 };
const STRIKES_FOR_TERMINATION = 5;
const MIN_SUSPENSION_MS = 60 * 60 * 1000;
const MAX_SUSPENSION_MS = 30 * 24 * 60 * 60 * 1000;

const APPLICATION_STAFF_ROLE_IDS = ['1459609014865236030', '1482017095117176873', '1459609014852784441', '1573703357091020811', '1509607296421068890'];
const STAFF_ROLE_IDS = new Set([
  ...ALL_MANAGED_ROLE_IDS,
  HIGH_RANK_ROLE_ID,
  PROMOTABLE_STAFF_ROLE_ID,
  ON_DUTY_ROLE_ID,
  ON_BREAK_ROLE_ID,
  ...APPLICATION_STAFF_ROLE_IDS
]);

const TYPES = {
  verbal_warning: { label: 'Verbal Warning' },
  warning:       { label: 'Warning' },
  strike:        { label: 'Strike' },
  suspension:    { label: 'Suspension' },
  investigation: { label: 'Investigation' },
  termination:   { label: 'Termination' },
  demotion:      { label: 'Demotion' }
};
const STRIP_TYPES = ['suspension', 'investigation', 'termination'];

const ORDINALS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth', 'Ninth', 'Tenth'];
function ordinal(n) { return ORDINALS[n - 1] || `${n}th`; }

function numberLabel(type, n) {
  return `${ordinal(n)} ${TYPES[type]?.label || type}`;
}

function parseDuration(input) {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(String(input || ''));
  if (!match) return { ok: false, error: `"${input}" isn't a valid duration. Try something like \`3d\`, \`12h\` or \`1w\`.` };
  const value = parseFloat(match[1]);
  const unit = (match[2] || 'd').toLowerCase();
  let unitMs;
  if (['m', 'min', 'mins', 'minute', 'minutes'].includes(unit)) unitMs = 60 * 1000;
  else if (['h', 'hr', 'hrs', 'hour', 'hours'].includes(unit)) unitMs = 60 * 60 * 1000;
  else if (['d', 'day', 'days'].includes(unit)) unitMs = 24 * 60 * 60 * 1000;
  else if (['w', 'wk', 'wks', 'week', 'weeks'].includes(unit)) unitMs = 7 * 24 * 60 * 60 * 1000;
  else return { ok: false, error: `"${input}" isn't a valid duration. Try something like \`3d\`, \`12h\` or \`1w\`.` };

  const ms = Math.round(value * unitMs);
  if (ms < MIN_SUSPENSION_MS) return { ok: false, error: 'A suspension must be at least 1 hour long.' };
  if (ms > MAX_SUSPENSION_MS) return { ok: false, error: 'A suspension can be at most 30 days long.' };
  return { ok: true, ms };
}

function formatDuration(ms) {
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const parts = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (hours) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
  return parts.join(' ') || 'under an hour';
}

const unix = date => Math.floor(new Date(date).getTime() / 1000);
const clip = (text, max) => (text && text.length > max ? `${text.slice(0, max - 1)}...` : text);

function seniorityFromRoleIds(roleIds) {
  let best = null;
  for (const id of roleIds) {
    const rank = RANKS_BY_ID.get(id);
    if (rank && (!best || rank.index < best.index)) best = rank;
  }
  return best;
}

function titleFromRoleIds(roleIds) {
  const tagIds = new Set(Object.values(TEAM_TAGS));
  let bestTitle = null, bestTag = null;
  for (const id of roleIds) {
    const rank = RANKS_BY_ID.get(id);
    if (!rank) continue;
    if (tagIds.has(id)) { if (!bestTag || rank.index < bestTag.index) bestTag = rank; }
    else if (!bestTitle || rank.index < bestTitle.index) bestTitle = rank;
  }
  return bestTitle || bestTag;
}

function hasInfractionAccess(member) {
  if (member.id === member.guild.ownerId) return true;
  if (member.roles.cache.has(HIGH_RANK_ROLE_ID)) return true;
  const seniority = getMemberSeniority(member);
  return !!seniority && seniority.index <= HIGH_RANK_THRESHOLD_INDEX;
}

async function getActiveStripRecords(guildId, userId) {
  return StaffInfraction.find({ guildId, userId, status: 'active', type: { $in: STRIP_TYPES } });
}

async function countActive(guildId, userId, type) {
  return StaffInfraction.countDocuments({ guildId, userId, type, status: 'active' });
}

async function checkTargetEligibility(guild, issuerMember, targetMember) {
  if (targetMember.user?.bot) return { ok: false, error: 'You can\'t infract a bot.' };
  if (targetMember.id === issuerMember.id) return { ok: false, error: 'You can\'t infract yourself.' };
  if (targetMember.id === guild.ownerId) return { ok: false, error: 'The server owner can\'t be infracted.' };

  const stripRecords = await getActiveStripRecords(guild.id, targetMember.id);
  const effectiveIds = new Set([...targetMember.roles.cache.keys(), ...stripRecords.flatMap(r => r.savedRoleIds || [])]);

  if (![...effectiveIds].some(id => STAFF_ROLE_IDS.has(id))) {
    return { ok: false, error: `${targetMember} isn't a staff member (no staff roles, and no active suspension/investigation).` };
  }

  if (issuerMember.id !== guild.ownerId) {
    const mine = getMemberSeniority(issuerMember);
    const theirs = seniorityFromRoleIds(effectiveIds);
    if (theirs && (!mine || theirs.index < mine.index)) {
      return { ok: false, error: `You can't infract someone above your own team rank (${theirs.name}).` };
    }
  }
  return { ok: true, effectiveIds, stripRecords };
}

async function checkTypeRules(guildId, userId, type, { auto = false, bypassWarningLimit = false } = {}) {
  if (type === 'warning') {
    const active = await countActive(guildId, userId, 'warning');
    if (active >= MAX_ACTIVE_WARNINGS && !bypassWarningLimit) {
      return { ok: false, error: `They already have the maximum of ${MAX_ACTIVE_WARNINGS} active warnings - issue a strike instead (or lift a warning first).` };
    }
  }
  if (type === 'verbal_warning') {
    const previous = await StaffInfraction.countDocuments({ guildId, userId, type: 'verbal_warning', status: { $ne: 'voided' } });
    if (previous > 0) return { ok: true, notice: `This staff member already has ${previous} previous verbal warning${previous === 1 ? '' : 's'}. A new verbal warning is still allowed.` };
  }
  if (type === 'investigation') {
    const existing = await StaffInfraction.findOne({ guildId, userId, type: 'investigation', status: 'active' });
    if (existing) return { ok: false, error: `They're already under investigation (Case #${existing.caseNumber}).` };
  }
  if (type === 'suspension' && !auto) {
    const existing = await StaffInfraction.findOne({ guildId, userId, type: 'suspension', status: 'active' });
    if (existing) return { ok: false, error: `They're already suspended (Case #${existing.caseNumber}, ends <t:${unix(existing.endsAt)}:R>).` };
  }
  if (type === 'termination') {
    const existing = await StaffInfraction.findOne({ guildId, userId, type: 'termination', status: 'active' });
    if (existing) return { ok: false, error: `They've already been terminated (Case #${existing.caseNumber}).` };
  }
  return { ok: true };
}

const pendingInfractions = new Map();
const PENDING_TTL_MS = 15 * 60 * 1000;

function storePending(data) {
  const now = Date.now();
  for (const [key, value] of pendingInfractions) {
    if (now - value.createdAt > PENDING_TTL_MS) pendingInfractions.delete(key);
  }
  const key = `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  pendingInfractions.set(key, { ...data, createdAt: now });
  return key;
}
const peekPending = key => pendingInfractions.get(key) || null;
const takePending = key => { const v = pendingInfractions.get(key) || null; pendingInfractions.delete(key); return v; };

async function nextCaseNumber(guildId) {
  const counter = await InfractionCounter.findOneAndUpdate({ guildId }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return counter.seq;
}

async function stripStaffRoles(guild, member, reason) {
  const current = member.roles.cache.filter(role => STAFF_ROLE_IDS.has(role.id));
  if (current.size === 0) return { removed: [], skipped: [], error: null };

  const botPosition = guild.members.me?.roles?.highest?.position ?? 0;
  const removable = current.filter(role => !role.managed && role.position < botPosition);
  const skipped = current.filter(role => !removable.has(role.id)).map(role => role.id);

  let error = null;
  let removed = [...removable.keys()];
  if (removed.length) {
    try {
      await member.roles.remove(removed, reason);
    } catch (err) {
      console.error(`[Infractions] Failed to remove staff roles from ${member.id}:`, err.message);
      error = err.message;
      removed = [];
    }
  }
  return { removed, skipped, error };
}

async function restoreStaffRoles(guild, member, roleIds, reason) {
  const botPosition = guild.members.me?.roles?.highest?.position ?? 0;
  const restorable = [];
  const failed = [];
  for (const id of roleIds) {
    const role = guild.roles.cache.get(id);
    if (!role) { failed.push(id); continue; }
    if (role.managed || role.position >= botPosition) { failed.push(id); continue; }
    restorable.push(id);
  }
  if (restorable.length) {
    try {
      await member.roles.add(restorable, reason);
    } catch (err) {
      console.error(`[Infractions] Failed to restore staff roles for ${member.id}:`, err.message);
      return { restored: [], failed: roleIds, error: err.message };
    }
  }
  return { restored: restorable, failed, error: null };
}

async function syncInGame(guild, userId) {
  const verification = await Verification.findOne({ discordId: userId }).catch(() => null);
  if (!verification) return 'no_roblox';
  try {
    const fresh = await guild.members.fetch({ user: userId, force: true });
    await rankSync.syncMember(guild, fresh);
    return 'synced';
  } catch (err) {
    console.error(`[Infractions] In-game sync failed for ${userId}:`, err.message);
    return 'error';
  }
}

const IN_GAME_TEXT = {
  synced: 'ER:LC permissions updated',
  no_roblox: 'No linked Roblox account - ER:LC permissions must be changed manually',
  error: 'ER:LC permission update failed - check manually'
};

async function endActiveShiftAndLoa(guild, userId, endedById, { endLoa = false } = {}) {
  try {
    const active = await shifts.getActiveShift(guild.id, userId);
    if (active) await shifts.endShift(guild, { discordId: userId, forcedBy: endedById });
  } catch (err) {
    console.error('[Infractions] Failed to end active shift:', err.message);
  }
  if (endLoa) {
    try {
      const record = await LeaveOfAbsence.findOne({ guildId: guild.id, discordId: userId, status: 'approved', endsAt: { $gt: new Date() } });
      if (record) await loa.endEarly(guild, record._id, userId);
    } catch (err) {
      console.error('[Infractions] Failed to end active LOA:', err.message);
    }
  }
}

async function getActiveBlacklist(guildId, discordId) {
  return StaffBlacklist.findOne({ guildId, discordId, active: true });
}

async function addBlacklist(guild, userId, { reason, issuedById, caseNumber }) {
  await StaffBlacklist.create({ guildId: guild.id, discordId: userId, caseNumber, reason, issuedById });
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) {
    await member.roles.add(BLACKLIST_ROLE_ID, `Staff blacklist (Case #${caseNumber})`).catch(err => {
      console.error('[Infractions] Failed to add blacklist role:', err.message);
    });
  }
}

async function removeBlacklist(guild, userId, removedById) {
  const entries = await StaffBlacklist.find({ guildId: guild.id, discordId: userId, active: true });
  for (const entry of entries) {
    entry.active = false;
    entry.removedAt = new Date();
    entry.removedById = removedById;
    await entry.save();
  }
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) {
    await member.roles.remove(BLACKLIST_ROLE_ID, 'Staff blacklist removed').catch(() => null);
  }
}

function bannerGallery(url) {
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));
}
const smallDivider = () => new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true);

function buildAnnouncementContainer(doc, targetUser) {
  const voided = doc.status === 'voided';
  const statusLabel = {
    active: 'Active Infraction',
    completed: 'Suspension Completed',
    lifted: 'Infraction Lifted',
    voided: 'Infraction Voided'
  }[doc.status] || 'Infraction Status';
  const lines = [
    `## Staff Infraction${voided ? ' - VOIDED' : ''}`,
    voided
      ? `This staff infraction for <@${doc.userId}> has been voided and no longer counts toward their active record.`
      : doc.status === 'lifted'
        ? `This infraction for <@${doc.userId}> has been lifted. Review the case details below.`
        : doc.status === 'completed'
          ? `This suspension for <@${doc.userId}> has been completed. Review the case details below.`
          : `This notice records a staff infraction issued to <@${doc.userId}> in the **AKSRP Staff Team**. Review the case details below.`,
    '',
    '### Case Details',
    `> **Issued by:** <@${doc.issuedById}>`,
    `> **Type:** ${TYPES[doc.type].label}`,
    ...(['warning', 'strike'].includes(doc.type) ? [`> **Infraction:** ${numberLabel(doc.type, doc.typeNumber)}`] : []),
    `> **Case ID:** #${doc.caseNumber}`,
    `> **Reason:** ${doc.reason}`
  ];

  if (doc.type === 'suspension' && doc.endsAt) {
    lines.push(`> **Suspension ends:** <t:${unix(doc.endsAt)}:F> (<t:${unix(doc.endsAt)}:R>)`);
  }
  if (doc.type === 'verbal_warning' && doc.typeNumber > 1) {
    lines.push(`> **Record:** This is ${numberLabel(doc.type, doc.typeNumber)}. Verbal warnings are repeatable and remain on the staff record.`);
  }
  if (doc.type === 'termination') {
    lines.push(`> **Old rank:** ${doc.oldRankId ? `<@&${doc.oldRankId}>` : 'None'}`, `> **Staff blacklist:** ${doc.blacklisted ? 'Yes' : 'No'}`);
  }
  if (doc.type === 'demotion') {
    lines.push(`> **Old rank:** ${doc.oldRankId ? `<@&${doc.oldRankId}>` : doc.oldRankName || 'None'}`, `> **New rank:** ${doc.newRankId ? `<@&${doc.newRankId}>` : doc.newRankName || 'None'}`);
  }
  if (doc.type === 'investigation') {
    lines.push('', `> **Investigator:** <@${doc.issuedById}>`,
      '> Your staff permissions are suspended while this investigation is active. Please use the automatically opened ticket to discuss the case.');
  }
  if (voided) {
    lines.push('', `> **Voided by:** <@${doc.endedById}>${doc.endReason ? `\n> **Void reason:** ${doc.endReason}` : ''}`);
  }

  const caseButton = new ButtonBuilder()
    .setCustomId(`infraction_case_${doc.caseNumber}`)
    .setStyle(ButtonStyle.Secondary)
    .setLabel(`Case ID: #${doc.caseNumber}`)
    .setDisabled(true);
  const statusButton = new ButtonBuilder()
    .setCustomId(`infraction_status_${doc.caseNumber}`)
    .setStyle(voided ? ButtonStyle.Danger : doc.status === 'completed' ? ButtonStyle.Success : ButtonStyle.Secondary)
    .setLabel(statusLabel)
    .setDisabled(true);

  const container = new ContainerBuilder();
  if (TOP_BANNER_URL) container.addMediaGalleryComponents(bannerGallery(TOP_BANNER_URL));
  container.addSeparatorComponents(smallDivider())
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(clip(lines.join('\n'), 3900)))
        .setThumbnailAccessory(new ThumbnailBuilder().setURL(targetUser.displayAvatarURL({ extension: 'png', size: 256 })))
    )
    .addActionRowComponents(new ActionRowBuilder().addComponents(caseButton, statusButton));
  if (BOTTOM_BANNER_URL) container.addMediaGalleryComponents(bannerGallery(BOTTOM_BANNER_URL));
  return container}

const STATUS_TEXT = { active: 'Active', completed: 'Completed', lifted: 'Lifted early', voided: 'Voided' };

function buildLogContainer(doc, { announcementUrl = null } = {}) {
  const lines = [
    '## Staff Infraction log',
    '',
    'This is a Staff infraction log, here you can review basic information about the case.',
    '',
    '> Information:',
    `Case Number: ${doc.caseNumber}`,
    `Type: ${TYPES[doc.type].label} (${numberLabel(doc.type, doc.typeNumber)})`,
    `Status: ${STATUS_TEXT[doc.status] || doc.status}`,
    `Issued by: <@${doc.issuedById}>${doc.autoGenerated ? ' *(automatic)*' : ''}`,
    `Issued to: <@${doc.userId}>`,
    `Reason for infraction: ${doc.reason}`
  ];
  if (announcementUrl) lines.push(`Infraction message: [Jump to infraction](${announcementUrl})`);

  if (doc.type === 'suspension' && doc.endsAt) lines.push(`Suspended until: <t:${unix(doc.endsAt)}:R> (${formatDuration(doc.durationMs)})`);
  if (doc.type === 'verbal_warning' && doc.typeNumber > 1) lines.push(`Record: ${numberLabel(doc.type, doc.typeNumber)}; verbal warnings are repeatable and remain on the staff record.`);
  if (doc.type === 'termination') lines.push(`Old rank: ${doc.oldRankId ? `<@&${doc.oldRankId}>` : 'None'}`, `Blacklisted: ${doc.blacklisted ? 'Yes' : 'No'}`);
  if (doc.type === 'demotion') lines.push(`Old rank: ${doc.oldRankId ? `<@&${doc.oldRankId}>` : doc.oldRankName || 'None'}`, `New rank: ${doc.newRankId ? `<@&${doc.newRankId}>` : doc.newRankName || 'None'}`);
  if (doc.type === 'investigation' && doc.ticketChannelId) lines.push(`Investigation ticket: <#${doc.ticketChannelId}>`);
  if (doc.triggeredByCase) lines.push(`Triggered by: Case #${doc.triggeredByCase}`);
  if (STRIP_TYPES.includes(doc.type)) {
    if (doc.inGameStatus) lines.push(`In-game: ${IN_GAME_TEXT[doc.inGameStatus] || doc.inGameStatus}`);
    if (doc.skippedRoleIds?.length) lines.push(`<:hazard:1516053028258451456> Couldn't remove: ${doc.skippedRoleIds.map(id => `<@&${id}>`).join(' ')} (move the bot's role higher)`);
  }
  if (doc.dmDelivered === false) lines.push('DM: could not be delivered (their DMs are closed)');
  if (doc.status === 'voided') lines.push(`Voided by <@${doc.endedById}>${doc.endReason ? `: ${doc.endReason}` : ''}`);
  if (doc.status === 'lifted') lines.push(`Lifted by <@${doc.endedById}>${doc.endReason ? `: ${doc.endReason}` : ''}`);

  lines.push('', '**Evidence:**');
  if (!doc.evidenceRef) lines.push('*No picture - this case was issued automatically.*');

  const voidButton = new ButtonBuilder()
    .setCustomId(`infraction_void_${doc.caseNumber}`)
    .setStyle(ButtonStyle.Secondary)
    .setLabel(doc.status === 'voided' ? 'Voided' : 'Void infraction')
    .setDisabled(doc.status === 'voided');

  // CHANGED: Now allows lifting ANY active infraction (warnings, strikes, etc.)
  const canLift = doc.status === 'active';
  const liftButton = new ButtonBuilder()
    .setCustomId(`infraction_lift_${doc.caseNumber}`)
    .setStyle(ButtonStyle.Secondary)
    .setLabel(doc.status === 'lifted' ? 'Lifted' : 'Lift infraction')
    .setDisabled(!canLift);

  const container = new ContainerBuilder();
  if (TOP_BANNER_URL) container.addMediaGalleryComponents(bannerGallery(TOP_BANNER_URL));
  container.addSeparatorComponents(smallDivider())
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(clip(lines.join('\n'), 3900)));

  if (doc.evidenceRef) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(doc.evidenceRef).setSpoiler(true))
    );
  }

  container.addActionRowComponents(new ActionRowBuilder().addComponents(voidButton, liftButton));

  container.addSeparatorComponents(smallDivider());
  if (BOTTOM_BANNER_URL) container.addMediaGalleryComponents(bannerGallery(BOTTOM_BANNER_URL));
  return container;
}

const v2 = { flags: MessageFlags.IsComponentsV2 };
const messageUrl = (guildId, channelId, messageId) => `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;

function simpleContainer(text) {
  return new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

async function dmUser(client, userId, container) {
  try {
    const user = await client.users.fetch(userId);
    await user.send({ components: [container], ...v2, allowedMentions: { parse: [] } });
    return true;
  } catch {
    return false;
  }
}

async function refreshCaseMessages(guild, doc) {
  await refreshInfractionBanners(guild).catch(() => null);
  const targetUser = await guild.client.users.fetch(doc.userId).catch(() => null);

  if (targetUser && doc.announcementChannelId && doc.announcementMessageId) {
    const channel = await guild.channels.fetch(doc.announcementChannelId).catch(() => null);
    const message = channel ? await channel.messages.fetch(doc.announcementMessageId).catch(() => null) : null;
    if (message) await message.edit({ components: [buildAnnouncementContainer(doc, targetUser)], ...v2 }).catch(err => console.error('[Infractions] announcement edit failed:', err.message));
  }

  if (doc.logChannelId && doc.logMessageId) {
    const channel = await guild.channels.fetch(doc.logChannelId).catch(() => null);
    const message = channel ? await channel.messages.fetch(doc.logMessageId).catch(() => null) : null;
    const announcementUrl = doc.announcementChannelId && doc.announcementMessageId
      ? messageUrl(guild.id, doc.announcementChannelId, doc.announcementMessageId) : null;
    if (message) await message.edit({ components: [buildLogContainer(doc, { announcementUrl })], ...v2, allowedMentions: { parse: [] } }).catch(err => console.error('[Infractions] log edit failed:', err.message));
  }
}

async function postLogNote(guild, text) {
  const channel = await guild.channels.fetch(INFRACTION_LOG_CHANNEL_ID).catch(() => null);
  if (channel) await channel.send({ components: [simpleContainer(text)], ...v2, allowedMentions: { parse: [] } }).catch(() => null);
}

async function prepareEvidence(caseNumber, evidence) {
  if (!evidence?.url) return { file: null, ref: null };
  const ext = (/\.(png|jpe?g|gif|webp)(?:\?|$)/i.exec(evidence.name || evidence.url)?.[1] || 'png').toLowerCase();
  const name = `evidence-case-${caseNumber}.${ext}`;
  try {
    const response = await fetch(evidence.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    return { file: new AttachmentBuilder(buffer, { name }), ref: `attachment://${name}` };
  } catch (err) {
    console.error('[Infractions] Could not download evidence, linking it directly instead:', err.message);
    return { file: null, ref: evidence.url };
  }
}

async function issueInfraction(guild, opts) {
  await refreshInfractionBanners(guild).catch(() => null);
  const {
    issuerId, targetId, type, reason, durationMs = null, blacklist = false,
    evidence = null, autoGenerated = false, triggeredByCase = null, newRankId = null,
    bypassWarningLimit = false, approvalGranted = false
  } = opts;

  const warnings = [];
  const target = await guild.members.fetch({ user: targetId, force: true }).catch(() => null);
  if (!target) return { ok: false, error: 'That person is no longer in the server.' };

  const rules = await checkTypeRules(guild.id, targetId, type, { auto: autoGenerated, bypassWarningLimit });
  if (!rules.ok) return rules;
  if (rules.notice) warnings.push(rules.notice);

  if (type === 'termination' && !approvalGranted) {
    if (!autoGenerated) {
      return { ok: false, error: 'Termination requires Management approval before it can be applied.' };
    }
    const approval = await require('./infractionApprovals').submitAutomaticTerminationRequest(guild, {
      target, issuerId, reason, blacklist, triggeredByCase
    });
    if (!approval.ok) return approval;
    const notice = approval.request.messageId
      ? `Termination approval requested from Management for strike Case #${triggeredByCase}.`
      : `Termination approval for strike Case #${triggeredByCase} is queued and will be posted when the approval channel is available.`;
    return { ok: true, pendingApproval: true, approvalRequest: approval.request, followUps: [], warnings: [notice] };
  }

  const caseNumber = await nextCaseNumber(guild.id);
  const typeNumber = (await StaffInfraction.countDocuments({ guildId: guild.id, userId: targetId, type, status: { $ne: 'voided' } })) + 1;

  const stripRecords = await getActiveStripRecords(guild.id, targetId);
  if (type === 'demotion' && stripRecords.length) {
    return { ok: false, error: 'They have an active suspension or investigation. End it before changing their rank.' };
  }
  const effectiveIds = new Set([...target.roles.cache.keys(), ...stripRecords.flatMap(r => r.savedRoleIds || [])]);
  const oldRank = titleFromRoleIds(effectiveIds);
  const newRank = type === 'demotion' ? getRank(newRankId) : null;
  if (type === 'demotion') {
    if (!newRank || Object.values(TEAM_TAGS).includes(newRank.id)) return { ok: false, error: 'Choose a valid staff rank for the demotion.' };
    if (!oldRank) return { ok: false, error: 'That staff member has no current rank to demote.' };
    if (newRank.index <= oldRank.index) return { ok: false, error: `The new rank must be below their current rank (${oldRank.name}).` };
  }

  const doc = await StaffInfraction.create({
    guildId: guild.id, caseNumber, userId: targetId, issuedById: issuerId,
    type, typeNumber, reason,
    durationMs: type === 'suspension' ? durationMs : null,
    endsAt: type === 'suspension' ? new Date(Date.now() + durationMs) : null,
    blacklisted: type === 'termination' ? !!blacklist : false,
    oldRankId: oldRank?.id || null, oldRankName: oldRank?.name || null,
    newRankId: newRank?.id || null, newRankName: newRank?.name || null,
    autoGenerated, triggeredByCase
  });

  if (type === 'demotion') {
    const finalRoleIds = computeRevertedRoleIds(target, newRank);
    try {
      await target.roles.set([...finalRoleIds], `Staff demotion - Case #${caseNumber}`);
      doc.inGameStatus = await syncInGame(guild, targetId);
      if (doc.inGameStatus !== 'synced') warnings.push(IN_GAME_TEXT[doc.inGameStatus]);
    } catch (err) {
      await doc.deleteOne().catch(() => null);
      return { ok: false, error: `Discord rejected the rank change: ${err.message}` };
    }
  }

  if (STRIP_TYPES.includes(type)) {
    await endActiveShiftAndLoa(guild, targetId, issuerId, { endLoa: type === 'termination' });

    const stripped = await stripStaffRoles(guild, target, `Staff ${type} - Case #${caseNumber}`);
    doc.savedRoleIds = stripped.removed;
    doc.skippedRoleIds = stripped.skipped;
    if (stripped.error) warnings.push(`Couldn't remove staff roles: ${stripped.error}`);
    if (stripped.skipped.length) warnings.push(`The bot can't remove ${stripped.skipped.length} role(s) - move its role above them.`);

    doc.inGameStatus = await syncInGame(guild, targetId);
    if (doc.inGameStatus !== 'synced') warnings.push(IN_GAME_TEXT[doc.inGameStatus]);
  }

  if (type === 'termination') {
    await StaffQuotaStreak.deleteMany({ guildId: guild.id, discordId: targetId }).catch(() => null);
    if (blacklist) await addBlacklist(guild, targetId, { reason, issuedById: issuerId, caseNumber });
  }

  if (type === 'investigation') {
    const ticketResult = await tickets.openTicket(
      guild, target, 'management',
      { description: `Staff investigation opened by <@${issuerId}> - ${reason}` },
      {
        bypassLimits: true, restrictedOpener: true, infractionCase: caseNumber,
        extraViewerIds: issuerId === guild.client.user.id ? [] : [issuerId]
      }
    ).catch(err => ({ ok: false, error: err.message }));
    if (ticketResult.ok) {
      doc.ticketId = String(ticketResult.ticket._id);
      doc.ticketChannelId = ticketResult.channel.id;
    } else {
      warnings.push(`The investigation ticket couldn't be opened: ${ticketResult.error}`);
    }
  }

  await doc.save();

  const announceChannel = await guild.channels.fetch(INFRACTION_CHANNEL_ID).catch(() => null);
  const announcement = buildAnnouncementContainer(doc, target.user);
  if (announceChannel) {
    const sent = await announceChannel.send({ components: [announcement], ...v2, allowedMentions: { users: [targetId] } })
      .catch(err => { console.error('[Infractions] announcement failed:', err.message); return null; });
    if (sent) { doc.announcementChannelId = announceChannel.id; doc.announcementMessageId = sent.id; }
  }
  if (!doc.announcementMessageId) warnings.push(`The announcement couldn't be posted in <#${INFRACTION_CHANNEL_ID}>.`);

  doc.dmDelivered = await dmUser(guild.client, targetId, announcement);

  const prepared = await prepareEvidence(caseNumber, evidence);
  doc.evidenceRef = prepared.ref;

  const logChannel = await guild.channels.fetch(INFRACTION_LOG_CHANNEL_ID).catch(() => null);
  if (logChannel) {
    const announcementUrl = doc.announcementMessageId ? messageUrl(guild.id, doc.announcementChannelId, doc.announcementMessageId) : null;
    const sent = await logChannel.send({
      components: [buildLogContainer(doc, { announcementUrl })], ...v2,
      files: prepared.file ? [prepared.file] : [], allowedMentions: { parse: [] }
    }).catch(err => { console.error('[Infractions] log failed:', err.message); return null; });
    if (sent) { doc.logChannelId = logChannel.id; doc.logMessageId = sent.id; }
  }
  if (!doc.logMessageId) warnings.push(`The log entry couldn't be posted in <#${INFRACTION_LOG_CHANNEL_ID}>.`);

  await doc.save();

  const followUps = [];
  if (type === 'strike') {
    const botId = guild.client.user.id;
    const strikeCount = doc.typeNumber;
    let escalation = null;
    if (STRIKE_SUSPENSIONS[strikeCount]) {
      escalation = {
        type: 'suspension', durationMs: STRIKE_SUSPENSIONS[strikeCount],
        reason: `Automatic suspension - reached ${strikeCount} active strikes (Case #${caseNumber}).`
      };
    } else if (strikeCount >= STRIKES_FOR_TERMINATION) {
      escalation = {
        type: 'termination', blacklist: false,
        reason: `Automatic termination - reached ${strikeCount} active strikes (Case #${caseNumber}).`
      };
    }
    if (escalation) {
      const result = await issueInfraction(guild, {
        issuerId: botId, targetId, autoGenerated: true, triggeredByCase: caseNumber, ...escalation
      });
      if (result.ok) {
        if (result.doc) followUps.push(result.doc);
        if (result.followUps?.length) followUps.push(...result.followUps);
        warnings.push(...result.warnings);
      } else {
        warnings.push(`Automatic ${escalation.type} could not be issued: ${result.error}`);
      }
    }
  }

  return { ok: true, doc, followUps, warnings };
}

async function releaseStripRecord(guild, doc, { newStatus, endedById, reason }) {
  doc.status = newStatus;
  doc.endedById = endedById;
  doc.endedAt = new Date();
  doc.endReason = reason || null;

  if (doc.type === 'termination' && doc.blacklisted && newStatus === 'voided') {
    await removeBlacklist(guild, doc.userId, endedById);
  }
  if (doc.type === 'investigation') await unrestrictInvestigationTicket(guild, doc, endedById, newStatus);

  const savedRoleIds = doc.savedRoleIds || [];
  await doc.save();

  const remaining = await getActiveStripRecords(guild.id, doc.userId);
  if (remaining.length) {
    const next = remaining[0];
    next.savedRoleIds = [...new Set([...(next.savedRoleIds || []), ...savedRoleIds])];
    await next.save();
    return { restored: false, handedOverTo: next.caseNumber };
  }

  const member = await guild.members.fetch(doc.userId).catch(() => null);
  if (!member) return { restored: false, notInServer: true };

  const result = savedRoleIds.length
    ? await restoreStaffRoles(guild, member, savedRoleIds, `Staff ${doc.type} ended - Case #${doc.caseNumber}`)
    : { restored: [], failed: [], error: null };
  const inGame = await syncInGame(guild, doc.userId);
  return { restored: true, ...result, inGame };
}

async function releaseDemotion(guild, doc, voidedById, reason) {
  const member = await guild.members.fetch(doc.userId).catch(() => null);
  let restored = [];
  if (member) {
    const previousRoles = new Set(member.roles.cache.keys());
    const oldRank = doc.oldRankId ? getRank(doc.oldRankId) : null;
    try {
      const restoredRoleIds = computeRevertedRoleIds(member, oldRank);
      await member.roles.set([...restoredRoleIds], `Demotion Case #${doc.caseNumber} voided by ${voidedById}`);
      restored = [...restoredRoleIds].filter(id => !previousRoles.has(id));
    } catch (err) {
      return { ok: false, error: `Discord rejected restoring the previous rank: ${err.message}` };
    }
  }

  doc.status = 'voided';
  doc.endedById = voidedById;
  doc.endedAt = new Date();
  doc.endReason = reason || null;
  await doc.save();
  if (!member) return { ok: true, release: { restored: false, notInServer: true } };
  const inGame = await syncInGame(guild, doc.userId);
  return { ok: true, release: { restored: true, restored, inGame } };
}

async function unrestrictInvestigationTicket(guild, doc, endedById, newStatus) {
  if (!doc.ticketId) return;
  try {
    const Ticket = require('../models/Ticket');
    const ticket = await Ticket.findById(doc.ticketId);
    if (!ticket) return;
    ticket.restrictedOpener = false;
    await ticket.save();
    const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
    if (channel && ticket.status !== 'closed') {
      await channel.send({
        components: [simpleContainer(`### Investigation ${newStatus === 'voided' ? 'voided' : 'concluded'}\nCase #${doc.caseNumber} was ${newStatus === 'voided' ? 'voided' : 'lifted'} by <@${endedById}>. Staff can close this ticket whenever they're ready.`)],
        ...v2, allowedMentions: { parse: [] }
      }).catch(() => null);
    }
    // Rewrite the opening panel's "investigation has been opened"
    // sentence so the ticket stops reading as ongoing (the note
    // above alone left the panel contradicting the case status).
    try {
      if (channel && ticket.openingMessageId) {
        const opening = await channel.messages.fetch(ticket.openingMessageId).catch(() => null);
        const raw = opening?.components?.[0]?.toJSON?.();
        if (raw) {
          let changed = false;
          const verdict = newStatus === 'voided' ? 'voided' : 'concluded';
          const walk = (node) => {
            if (!node || typeof node !== 'object') return;
            if (node.type === 10 && typeof node.content === 'string') {
              const next = node.content.replace(
                /A staff investigation \(Case #\d+\) has been opened for <@\d+>\. Please discuss anything regarding it here and remain respectful\. Only staff can close this ticket\./,
                `The staff investigation (Case #${doc.caseNumber}) has been ${verdict}. Only staff can close this ticket.`,
              );
              if (next !== node.content) { node.content = next; changed = true; }
            }
            for (const key of ['components', 'items']) if (Array.isArray(node[key])) node[key].forEach(walk);
          };
          walk(raw);
          if (changed) await opening.edit({ components: [raw], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        }
      }
    } catch {}
  } catch (err) {
    console.error('[Infractions] Failed to update investigation ticket:', err.message);
  }
}

function releaseSummary(release) {
  if (release.handedOverTo) return `Their staff roles stay removed because Case #${release.handedOverTo} is still active.`;
  if (release.notInServer) return 'They\'re no longer in the server, so no roles could be restored.';
  const parts = [];
  if (release.restored) parts.push(`${release.restored.length ?? 0} staff role(s) restored`);
  if (release.failed?.length) parts.push(`${release.failed.length} role(s) couldn't be restored`);
  if (release.inGame) parts.push(IN_GAME_TEXT[release.inGame]);
  return parts.join(' · ');
}

async function voidInfraction(guild, caseNumber, voidedById, reason) {
  const doc = await StaffInfraction.findOne({ guildId: guild.id, caseNumber });
  if (!doc) return { ok: false, error: `Case #${caseNumber} doesn't exist.` };
  if (doc.status === 'voided') return { ok: false, error: `Case #${caseNumber} is already voided.` };
  if (doc.userId === voidedById) return { ok: false, error: 'You can\'t void an infraction issued to yourself.' };

  let release = null;
  if (STRIP_TYPES.includes(doc.type) && doc.status === 'active') {
    release = await releaseStripRecord(guild, doc, { newStatus: 'voided', endedById: voidedById, reason });
  } else if (doc.type === 'demotion' && doc.status === 'active') {
    const result = await releaseDemotion(guild, doc, voidedById, reason);
    if (!result.ok) return result;
    release = result.release;
  } else {
    const wasBlacklistTermination = doc.type === 'termination' && doc.blacklisted;
    doc.status = 'voided';
    doc.endedById = voidedById;
    doc.endedAt = new Date();
    doc.endReason = reason || null;
    await doc.save();
    if (wasBlacklistTermination) await removeBlacklist(guild, doc.userId, voidedById);
  }

  await refreshCaseMessages(guild, doc);
  await postLogNote(guild, `### Case #${doc.caseNumber} voided\nVoided by <@${voidedById}> - ${reason || 'no reason given'}\nInfraction: ${TYPES[doc.type].label} for <@${doc.userId}>`);

  const dmText = release?.restored
    ? `### Infraction voided\nYour ${TYPES[doc.type].label.toLowerCase()} (Case #${doc.caseNumber}) was voided. Your staff roles and permissions have been restored.`
    : `### Infraction voided\nYour ${TYPES[doc.type].label.toLowerCase()} (Case #${doc.caseNumber}) was voided and removed from your record.`;
  await dmUser(guild.client, doc.userId, simpleContainer(dmText));

  return { ok: true, doc, release };
}

async function liftInfraction(guild, caseNumber, liftedById, reason) {
  const doc = await StaffInfraction.findOne({ guildId: guild.id, caseNumber });
  if (!doc) return { ok: false, error: `Case #${caseNumber} doesn't exist.` };
  if (doc.status !== 'active') return { ok: false, error: `Case #${caseNumber} isn't active (it's ${doc.status}).` };

  let release = null;
  if (STRIP_TYPES.includes(doc.type)) {
    release = await releaseStripRecord(guild, doc, { newStatus: 'lifted', endedById: liftedById, reason });
  } else {
    // Warnings / strikes / verbal warnings - just mark as lifted so they don't count as active
    doc.status = 'lifted';
    doc.endedById = liftedById;
    doc.endedAt = new Date();
    doc.endReason = reason || null;
    await doc.save();
  }

  await refreshCaseMessages(guild, doc);
  await postLogNote(guild, `### Case #${doc.caseNumber} lifted\nThe ${TYPES[doc.type].label.toLowerCase()} for <@${doc.userId}> was lifted by <@${liftedById}> - ${reason || 'no reason given'}`);

  let dmText = `### Your infraction has been lifted\nYour ${TYPES[doc.type].label.toLowerCase()} (Case #${doc.caseNumber}) was lifted by staff.`;
  if (release?.restored) dmText += ' Your staff roles and permissions have been restored.';
  await dmUser(guild.client, doc.userId, simpleContainer(dmText));

  return { ok: true, doc, release };
}

async function sweepExpiredSuspensions(client, guild) {
  const due = await StaffInfraction.find({ guildId: guild.id, type: 'suspension', status: 'active', endsAt: { $lte: new Date() } });
  for (const doc of due) {
    try {
      const release = await releaseStripRecord(guild, doc, { newStatus: 'completed', endedById: client.user.id, reason: 'Suspension ended.' });
      await refreshCaseMessages(guild, doc);
      await dmUser(client, doc.userId, simpleContainer(
        `### Your suspension has ended\nYour suspension (Case #${doc.caseNumber}) is over.${release.restored ? ' Your staff roles and ER:LC permissions have been restored - welcome back.' : ''}`
      ));
      await postLogNote(guild, `### Case #${doc.caseNumber} completed\nThe suspension for <@${doc.userId}> has ended. ${releaseSummary(release)}`);
      console.log(`[Infractions] Suspension Case #${doc.caseNumber} ended for ${doc.userId}.`);
    } catch (err) {
      console.error(`[Infractions] Failed to end suspension Case #${doc.caseNumber}:`, err);
    }
  }
}

module.exports = {
  INFRACTION_CHANNEL_ID, INFRACTION_LOG_CHANNEL_ID, BLACKLIST_ROLE_ID,
  MANAGEMENT_TEAM_ROLE_ID, TERMINATION_APPROVAL_CHANNEL_ID,
  MAX_ACTIVE_WARNINGS, STRIKE_SUSPENSIONS, STRIKES_FOR_TERMINATION, STAFF_ROLE_IDS, TYPES, STRIP_TYPES,
  ordinal, numberLabel, parseDuration, formatDuration, clip, unix,
  hasInfractionAccess, checkTargetEligibility, checkTypeRules, countActive, getActiveStripRecords,
  storePending, peekPending, takePending,
  getActiveBlacklist, issueInfraction, voidInfraction, liftInfraction, sweepExpiredSuspensions,
  buildAnnouncementContainer, buildLogContainer, releaseSummary, simpleContainer, messageUrl
};