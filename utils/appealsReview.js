// Appeals review shared by the Discord Approve/Deny buttons on the
// appeal-log message (core/interactions/buttons/appeals.js) and the deny
// modal (core/interactions/modals/appeals.js). Mirrors the dashboard API's
// PATCH /api/discord-staff/appeals/:id exactly: atomic pending→decided
// claim, unban / blacklist removal on approval, resolved-card edit, DM.
const Appeal = require('../models/Appeal');
const TicketBlacklist = require('../models/TicketBlacklist');
const ModCase = require('../models/ModCase');
const ErlcPunishment = require('../models/ErlcPunishment');
const erlc = require('./erlc');
const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');

const APPEAL_REVIEWER_ROLE_IDS = ['1482018691439923374', '1482018254158565416', '1482018777347395766'];
const APPEAL_TYPES = { ban: 'Ban Appeal', erlc_ban: 'ER:LC Ban Appeal', kick: 'Kick Appeal', ticket_blacklist: 'Ticket Blacklist Appeal', other: 'Other Appeal' };
const HIGH_RANK_ROLE_ID = '1482033963781325002';
const USER_REPORTS_CHANNEL_ID = process.env.USER_REPORTS_CHANNEL_ID || '1581276393038291007'; // Discord user reports (appeal type 'other') - NOT the appeals log

function canReviewAppeals(interaction, appealType) {
  const member = interaction.member;
  if (!member) return false;
  if (interaction.user.id === interaction.guild.ownerId) return true;
  if (member.permissions?.has?.(PermissionFlagsBits.Administrator)) return true;
  // ER:LC ban appeals may also be decided by High Rank+ (they own ER:LC bans).
  if (appealType === 'erlc_ban' && member.roles?.cache?.has?.(HIGH_RANK_ROLE_ID)) return true;
  return (member.roles?.cache?.some?.((r) => APPEAL_REVIEWER_ROLE_IDS.includes(r.id)) || false);
}

function buildResolvedAppealContainer(appeal) {
  const label = APPEAL_TYPES[appeal.type] || 'Appeal';
  const isReport = appeal.type === 'other';
  const created = appeal.discordAccountCreatedAt ? Math.floor(new Date(appeal.discordAccountCreatedAt).getTime() / 1000) : null;
  const mc = appeal.latestModCase;
  const reportedRaw = String(appeal.reportedUser || '').trim();
  const reportedIsId = /^\d{17,20}$/.test(reportedRaw);
  const reportedCreatedTs = reportedIsId ? Math.floor((Number(BigInt(reportedRaw) >> 22n) + 1420070400000) / 1000) : null;
  const lines = [
    `## ${isReport ? `Report ${appeal.status === 'approved' ? 'Actioned' : 'Dismissed'}` : `Appeal ${appeal.status === 'approved' ? 'Approved' : 'Denied'}`}`,
    `**Type:** ${isReport ? 'Report a Discord User' : label}`,
    `**${isReport ? 'Reported by' : 'Appellant'}:** <@${appeal.discordId}> (${appeal.discordUsername})`,
    `**Discord ID:** ${appeal.discordId}${created ? ` · **Account created:** <t:${created}:D>` : ''}`,
    ...(reportedRaw ? [`**Reported user:** ${reportedIsId ? `<@${reportedRaw}>` : reportedRaw}${reportedCreatedTs ? ` · account created <t:${reportedCreatedTs}:D>` : ''}`] : []),
    ...(appeal.robloxUsername ? [`**Roblox username:** ${appeal.robloxUsername}`] : []),
    ...(appeal.caseNumber ? [`**Related case:** #${appeal.caseNumber}`] : []),
    `**Submitted:** <t:${Math.floor(new Date(appeal.createdAt).getTime() / 1000)}:R>`,
    '',
    ...(isReport ? [] : [
      '**Mod case on record:**',
      mc
        ? `Case \`${mc.caseId}\` (${mc.action})${mc.moderatorId ? ` by <@${mc.moderatorId}>` : ''}${mc.timestamp ? ` · <t:${Math.floor(new Date(mc.timestamp).getTime() / 1000)}:D>` : ''}\n> ${mc.reason}`
        : '*No matching mod case found for this user.*',
      '',
    ]),
    `**${isReport ? 'What happened?' : 'Why were you banned?'}**`,
    `> ${String(appeal.whyBanned || '').split('\n').join('\n> ')}`,
    `**${isReport ? 'When did it happen?' : 'When were you banned?'}** ${appeal.bannedWhen || 'Not specified'}`,
    ...(isReport ? [] : [
      '**What would you do if somebody else does it?**',
      `> ${String(appeal.whatWouldYouDo || '').split('\n').join('\n> ')}`,
    ]),
  ];
  if (appeal.statement) {
    lines.push('', '**Anything else:**', `> ${String(appeal.statement).split('\n').join('\n> ')}`);
  }
  lines.push('', `**Reviewed by:** <@${appeal.reviewedBy}>`);
  if (appeal.reviewNote) lines.push(`**Review note:** ${appeal.reviewNote}`);
  return new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(lines.join('\n').slice(0, 3900))
  );
}

async function decideAppeal(client, guild, appealId, reviewerId, status, note, punishment = null) {
  const appeal = await Appeal.findOneAndUpdate(
    { _id: appealId, status: 'pending' },
    { $set: { status, reviewedBy: reviewerId, reviewedAt: new Date(), reviewNote: String(note || '').trim().slice(0, 1000) || null } },
    { new: true },
  ).catch(() => null);
  if (!appeal) {
    const existing = await Appeal.findById(appealId).catch(() => null);
    return { ok: false, error: existing ? `This appeal was already ${existing.status}.` : 'Appeal not found.' };
  }

  const effects = [];
  if (status === 'approved' && appeal.type === 'ban') {
    await guild.members.unban(appeal.discordId, 'Appeal approved').then(() => effects.push('unbanned')).catch(() => null);
    // Remove the ban record entirely (ModCase + ER:LC ban docs).
    const caseKey = appeal.caseNumber || appeal.latestModCase?.caseId;
    if (caseKey) {
      const del = await ModCase.deleteOne({ caseId: String(caseKey) }).catch(() => null);
      if (del?.deletedCount) effects.push('ban record removed');
    }
    if (appeal.robloxUsername) {
      const del2 = await ErlcPunishment.deleteMany({ guildId: guild.id, robloxUsername: appeal.robloxUsername, type: 'ban' }).catch(() => null);
      if (del2?.deletedCount && !effects.includes('ban record removed')) effects.push('ban record removed');
    }
  }
  if (status === 'approved' && appeal.type === 'erlc_ban') {
    // Lift the in-game ER:LC ban and remove its record.
    if (appeal.robloxUsername) {
      try { await erlc.sendCommand(guild.id, `:unban ${appeal.robloxUsername}`); effects.push('ER:LC unbanned'); } catch {}
      const del = await ErlcPunishment.deleteMany({ guildId: guild.id, robloxUsername: appeal.robloxUsername, type: 'ban' }).catch(() => null);
      if (del?.deletedCount) effects.push('ban record removed');
    }
    const caseKey = appeal.caseNumber || appeal.latestModCase?.caseId;
    if (caseKey && !String(caseKey).startsWith('PUN')) {
      const del = await ModCase.deleteOne({ caseId: String(caseKey) }).catch(() => null);
      if (del?.deletedCount && !effects.includes('ban record removed')) effects.push('ban record removed');
    }
  }
  if (status === 'approved' && appeal.type === 'kick') {
    const caseKey = appeal.caseNumber || appeal.latestModCase?.caseId;
    if (caseKey) {
      const del = await ModCase.deleteOne({ caseId: String(caseKey) }).catch(() => null);
      if (del?.deletedCount) effects.push('kick record removed');
    }
  }
  if (status === 'approved' && appeal.type === 'ticket_blacklist') {
    await TicketBlacklist.deleteOne({ guildId: guild.id, $or: [{ userId: appeal.discordId }, { discordId: appeal.discordId }] })
      .then(() => effects.push('blacklist removed')).catch(() => null);
  }

  // User reports (type 'other') are their own system: approving applies a
  // real Discord punishment (warn / timeout / kick / ban) to the reported
  // user - DM first, ModCase, log - exactly like the dashboard does.
  if (status === 'approved' && appeal.type === 'other' && punishment?.type && ['warn', 'timeout', 'kick', 'ban'].includes(punishment.type)) {
    const pun = punishment.type;
    const reportedRaw = String(appeal.reportedUser || '').trim();
    let targetId = /^\d{17,20}$/.test(reportedRaw) ? reportedRaw : null;
    if (!targetId && reportedRaw) {
      const q = reportedRaw.replace(/^@/, '').toLowerCase();
      targetId = guild.members.cache.find((mem) => mem.user.username.toLowerCase() === q || (mem.displayName || '').toLowerCase() === q)?.id || null;
    }
    if (!targetId) {
      effects.push('reported user not found on Discord - punishment not applied');
    } else {
      const reason = `User report approved: ${String(punishment.reason || appeal.whyBanned || '').trim().slice(0, 300) || 'No details provided'}`;
      const durationMs = Math.min(Math.max(parseInt(punishment.durationMs, 10) || 86400000, 300000), 28 * 86400000);
      const durLabel = durationMs % 86400000 === 0 ? `${durationMs / 86400000}d` : `${Math.round(durationMs / 3600000)}h`;
      const dmText = pun === 'warn'
        ? `### You have been warned\n**Reason:** ${reason}`
        : pun === 'timeout'
          ? `### You have been timed out\n**Duration:** ${durLabel}\n**Reason:** ${reason}`
          : pun === 'kick'
            ? `### You have been kicked\n**Reason:** ${reason}`
            : `### You have been banned\n**Reason:** ${reason}`;
      const targetUser = await client.users.fetch(targetId).catch(() => null);
      if (targetUser) {
        await targetUser.send({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(dmText.slice(0, 3900)))], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
      let applied = pun === 'warn';
      try {
        if (pun === 'ban') { await guild.members.ban(targetId, { reason: reason.slice(0, 500) }); applied = true; }
        else if (pun !== 'warn') {
          const member = await guild.members.fetch(targetId).catch(() => null);
          if (member) {
            if (pun === 'timeout') { await member.timeout(durationMs, reason); applied = true; }
            else if (pun === 'kick') { await member.kick(reason); applied = true; }
          }
        }
      } catch (e) { console.error('[Appeals] report punishment failed:', e.message); }
      const caseId = `${{ warn: 'WARN', timeout: 'TIMEOUT', kick: 'KICK', ban: 'BAN' }[pun]}-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;
      const caseDoc = await ModCase.create({ guildId: guild.id, userId: targetId, caseId, moderatorId: reviewerId, action: pun, reason, timestamp: new Date() }).catch(() => null);
      const logLines = [
        `## User Report ${pun === 'warn' ? 'Warning' : pun[0].toUpperCase() + pun.slice(1)}`,
        `**Reported user:** <@${targetId}>`,
        `**Reported as:** ${appeal.reportedUser || 'unknown'}`,
        `**Reported by:** <@${appeal.discordId}> (${appeal.discordUsername})`,
        `**Actioned by:** <@${reviewerId}>`,
        `**Case:** \`${caseId}\`${caseDoc ? '' : ' (not saved)'}`,
        '',
        `> ${reason}`,
      ];
      const logCh = await guild.channels.fetch(USER_REPORTS_CHANNEL_ID).catch(() => null);
      if (logCh) await logCh.send({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(logLines.join('\n').slice(0, 3900)))], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
      effects.push(applied ? `${pun} applied to <@${targetId}>${caseDoc ? ` (case ${caseId})` : ''}` : `could not apply ${pun} to <@${targetId}>`);
      if (caseDoc && !applied) effects.push('logged in mod history');
    }
  }

  // DM the appellant/reporter (same copy as the dashboard decision DM).
  const user = await client.users.fetch(appeal.discordId).catch(() => null);
  if (user) {
    const isReport = appeal.type === 'other';
    const dmLines = isReport ? [
      status === 'approved' ? '### Report actioned' : '### Report dismissed',
      status === 'approved'
        ? 'Your report was reviewed and actioned by the Discord Staff team. Thank you for reporting.'
        : 'Your report was reviewed and dismissed by the Discord Staff team.',
      ...(effects.length ? [`Action taken: ${effects.join(', ')}.`] : []),
      ...(appeal.reviewNote ? [`Note from staff: ${appeal.reviewNote}`] : []),
      '',
      'You can view your reports any time on the dashboard.',
    ] : [
      status === 'approved' ? '### Appeal approved' : '### Appeal denied',
      status === 'approved'
        ? 'Your appeal was approved by the Discord Staff team.'
        : 'Your appeal was reviewed and denied by the Discord Staff team.',
      ...(effects.length ? [`Action taken: ${effects.join(', ')}.`] : []),
      ...(appeal.reviewNote ? [`Note from staff: ${appeal.reviewNote}`] : []),
      '',
      'You can view your appeals any time on the dashboard.',
    ];
    const container = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(dmLines.join('\n')));
    const origin = process.env.FRONTEND_ORIGIN || '';
    if (/^https?:\/\//.test(origin)) {
      container.addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('View my appeals').setStyle(5).setURL(`${origin.replace(/\/+$/, '')}/appeals`)
      ));
    }
    await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
  }

  return { ok: true, appeal, effects };
}

module.exports = { APPEAL_REVIEWER_ROLE_IDS, USER_REPORTS_CHANNEL_ID, buildResolvedAppealContainer, canReviewAppeals, decideAppeal };
