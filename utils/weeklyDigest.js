const mongoose = require('mongoose');
const { ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('discord.js');
const shifts = require('./shifts');
const loa = require('./loa');
const LeaveOfAbsence = require('../models/LeaveOfAbsence');
const StaffInfractionAppeal = require('../models/StaffInfractionAppeal');
const ShiftAutoInfractionConfig = require('../models/ShiftAutoInfractionConfig');
const appealsReview = require('./appealsReview');

// Weekly staff digest DM (Mondays). Each quota-eligible member gets one
// DM with their current-week shift quota progress (trainers also see
// trainings hosted), their LOA status if on LOA or ending within 7
// days, and - for appeal reviewers - the pending appeal count.
// Deduped per (member, weekKey) via StaffDigestRun rows; timers.js
// ticks this hourly and the Monday gate + dedupe make re-runs safe.
const StaffDigestRun = mongoose.models.StaffDigestRun
  || mongoose.model('StaffDigestRun', new mongoose.Schema({}, { strict: false }));

let running = false;

async function loadQuotaCfg(guildId) {
  const fallback = { weeklyQuotaMs: shifts.WEEKLY_QUOTA_MS, trainerWeeklyQuota: shifts.TRAINER_WEEKLY_TRAINING_QUOTA };
  try {
    const cfg = await ShiftAutoInfractionConfig.findOne({ guildId }).lean();
    if (!cfg) return fallback;
    return {
      weeklyQuotaMs: cfg.weeklyQuotaMs > 0 ? cfg.weeklyQuotaMs : fallback.weeklyQuotaMs,
      trainerWeeklyQuota: (cfg.trainerWeeklyQuota === undefined || cfg.trainerWeeklyQuota === null) ? fallback.trainerWeeklyQuota : cfg.trainerWeeklyQuota,
    };
  } catch { return fallback; }
}

async function runWeeklyDigest(client) {
  if (running || mongoose.connection.readyState !== 1) return;
  const now = new Date();
  if (now.getUTCDay() !== 1) return; // Mondays (UTC) only
  running = true;
  try {
    const guildId = process.env.GUILD_ID || client.guilds.cache.first()?.id;
    if (!guildId) return;
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return;
    const weekStart = shifts.getWeekStart(new Date());
    const weekEnd = new Date(weekStart.getTime() + 7 * 86400000);
    const weekKey = shifts.getWeekKey(weekStart);
    const cfg = await loadQuotaCfg(guild.id);
    await guild.members.fetch().catch(() => null);
    const eligible = [...guild.members.cache.values()].filter(
      (m) => m.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID) || m.roles.cache.has(shifts.TRAINER_ROLE_ID)
    );
    let pendingAppeals = null;
    let sent = 0;
    for (const member of eligible) {
      const already = await StaffDigestRun.findOne({ guildId: guild.id, discordId: member.id, weekKey }).lean().catch(() => null);
      if (already) continue;
      const lines = ['### Your week ahead'];
      const onLoa = await loa.isOnApprovedLOA(guild.id, member.id).catch(() => false);
      if (onLoa) {
        lines.push('You are on approved LOA - weekly quotas do not apply while it runs.');
      } else {
        const totalMs = await shifts.getWeeklyTotalMs(guild.id, member.id, weekStart, weekEnd).catch(() => 0);
        const pct = cfg.weeklyQuotaMs > 0 ? Math.min(100, Math.round((totalMs / cfg.weeklyQuotaMs) * 100)) : 0;
        lines.push(`Shift quota this week: **${shifts.formatDuration(totalMs)} / ${shifts.formatDuration(cfg.weeklyQuotaMs)}** so far (${pct}%).`);
        if (member.roles.cache.has(shifts.TRAINER_ROLE_ID)) {
          const tc = await shifts.getWeeklyTrainingCount(guild.id, member.id, weekStart, weekEnd).catch(() => 0);
          lines.push(`Trainings hosted this week: **${tc}/${cfg.trainerWeeklyQuota}**.`);
        }
      }
      const endingSoon = await LeaveOfAbsence.findOne({
        guildId: guild.id, discordId: member.id, status: 'approved',
        endsAt: { $gte: now, $lte: new Date(now.getTime() + 7 * 86400000) },
      }).lean().catch(() => null);
      if (endingSoon) lines.push(`Your LOA ends <t:${Math.floor(new Date(endingSoon.endsAt).getTime() / 1000)}:R> - quotas apply again from then.`);
      let reviewer = false;
      try { reviewer = !!appealsReview.canReviewAppeals(member); } catch { /* not a reviewer */ }
      if (reviewer) {
        if (pendingAppeals == null) pendingAppeals = await StaffInfractionAppeal.countDocuments({ guildId: guild.id, status: 'pending' }).catch(() => 0);
        if (pendingAppeals > 0) lines.push(`There ${pendingAppeals === 1 ? 'is' : 'are'} **${pendingAppeals}** infraction appeal(s) waiting for review - Management, Infraction Appeals tab.`);
      }
      const container = new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(lines.join('\n'))
      );
      const dm = await member.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).then(() => true).catch(() => false);
      await StaffDigestRun.create({ guildId: guild.id, discordId: member.id, weekKey, remindedAt: new Date(), delivered: dm }).catch(() => null);
      if (dm) sent++;
    }
    console.log(`[WeeklyDigest] sent ${sent} digests for week ${weekKey}`);
  } catch (err) {
    console.error('[WeeklyDigest] failed:', err.message);
  } finally {
    running = false;
  }
}

module.exports = { runWeeklyDigest };
