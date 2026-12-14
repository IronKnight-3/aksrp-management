const mongoose = require('mongoose');
const { ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('discord.js');
const StaffTraining = require('../models/StaffTraining');

// Recertification reminders. A member's recert falls due
// settings.trainingRecertDays (default 90, Administration → Training
// Requirements) after their last PASSED training. Daily sweep: anyone
// due within 14 days (or overdue) gets one DM per last-pass date -
// deduped via RecertReminder rows keyed by (discordId, lastPassAt), so
// passing a new training re-arms the reminder for the next cycle.
const RecertReminder = mongoose.models.RecertReminder
  || mongoose.model('RecertReminder', new mongoose.Schema({}, { strict: false }));

let running = false;

async function recertDaysForGuild(guildId) {
  try {
    const { getGuildConfig } = require('./guildConfig');
    const cfg = await getGuildConfig(guildId);
    const v = cfg?.settings?.trainingRecertDays;
    const n = Number(v);
    if (v != null && Number.isFinite(n)) return Math.max(7, Math.min(3650, Math.floor(n)));
  } catch { /* default below */ }
  return 90;
}

async function runRecertReminders(client) {
  if (running || mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    const guildId = process.env.GUILD_ID || client.guilds.cache.first()?.id;
    if (!guildId) return;
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return;
    const days = await recertDaysForGuild(guildId);
    const windowMs = days * 86400000;
    const lookback = new Date(Date.now() - (windowMs + 366 * 86400000));
    const rows = await StaffTraining.find({
      guildId,
      startAt: { $gte: lookback },
      attendees: { $elemMatch: { result: 'pass' } },
    }).select('startAt attendees.traineeId attendees.result attendees.resultSubmittedAt').lean().catch(() => []);
    const lastPassByUser = new Map();
    for (const r of rows || []) {
      for (const a of r.attendees || []) {
        if (a.result !== 'pass') continue;
        const t = new Date(a.resultSubmittedAt || r.startAt || 0).getTime();
        if (!t) continue;
        const id = String(a.traineeId);
        if (!lastPassByUser.has(id) || t > lastPassByUser.get(id)) lastPassByUser.set(id, t);
      }
    }
    const now = Date.now();
    for (const [discordId, lastPassAt] of lastPassByUser.entries()) {
      const dueAt = lastPassAt + windowMs;
      if (dueAt - now > 14 * 86400000) continue; // not due soon yet
      const already = await RecertReminder.findOne({ guildId, discordId, lastPassAt: new Date(lastPassAt) }).lean().catch(() => null);
      if (already) continue;
      const member = await guild.members.fetch(discordId).catch(() => null);
      if (!member) continue;
      const overdue = dueAt < now;
      const dueTxt = `<t:${Math.floor(dueAt / 1000)}:D>`;
      const container = new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### Training recertification ${overdue ? 'overdue' : 'due soon'}\n` +
          `Your last passed training was <t:${Math.floor(lastPassAt / 1000)}:D>, and recertification falls due ${overdue ? 'now (it was due' : 'on'} ${dueTxt}${overdue ? ')' : ''} (${days}-day cycle).\n` +
          `Head to the **Trainings** page on the dashboard to see upcoming sessions you can join to recertify.`
        )
      );
      const dm = await member.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).then(() => true).catch(() => false);
      await RecertReminder.create({
        guildId, discordId, lastPassAt: new Date(lastPassAt), dueAt: new Date(dueAt),
        remindedAt: new Date(), delivered: dm,
      }).catch(() => null);
      console.log(`[Recert] ${overdue ? 'overdue' : 'due-soon'} reminder for ${discordId} (due ${new Date(dueAt).toISOString()}): ${dm ? 'DM sent' : 'DM failed, recorded anyway'}`);
    }
  } catch (err) {
    console.error('[Recert] sweep failed:', err.message);
  } finally {
    running = false;
  }
}

module.exports = { runRecertReminders, recertDaysForGuild };
