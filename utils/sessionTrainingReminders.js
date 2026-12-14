const mongoose = require('mongoose');
const { ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('discord.js');
const StaffTraining = require('../models/StaffTraining');
const training = require('./training');
const { recertDaysForGuild } = require('./recertReminders');

// Session-start training reminders: when a session starts (the startup
// announcement in sessionManagement), DM every trainee who has never
// passed a training or whose last pass is older than the recert cycle
// (settings.trainingRecertDays). Deduped to one DM per trainee per day
// via SessionTrainReminder rows keyed by (discordId, dayKey).
const SessionTrainReminder = mongoose.models.SessionTrainReminder
  || mongoose.model('SessionTrainReminder', new mongoose.Schema({}, { strict: false }));

let running = false;

async function runSessionTrainingReminders(client, guild) {
  if (running || mongoose.connection.readyState !== 1 || !guild) return;
  running = true;
  try {
    const guildId = guild.id;
    const days = await recertDaysForGuild(guildId);
    const lookback = new Date(Date.now() - ((days + 366) * 86400000));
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
    await guild.members.fetch().catch(() => null);
    const dayKey = new Date().toISOString().slice(0, 10);
    let sent = 0;
    for (const member of guild.members.cache.values()) {
      if (!member.roles.cache.has(training.TRAINEE_ROLE_ID)) continue;
      const lastPassAt = lastPassByUser.get(member.id) || null;
      const overdue = lastPassAt != null && (Date.now() - lastPassAt > days * 86400000);
      if (lastPassAt != null && !overdue) continue;
      const already = await SessionTrainReminder.findOne({ guildId, discordId: member.id, dayKey }).lean().catch(() => null);
      if (already) continue;
      const body = lastPassAt == null
        ? 'A session is starting and you have not passed a staff training yet. Trainees are expected to get their trainings done - head to the **Trainings** page on the dashboard to see upcoming sessions you can join.'
        : `A session is starting and your last passed training was <t:${Math.floor(lastPassAt / 1000)}:D> - recertification is overdue on the ${days}-day cycle. Head to the **Trainings** page on the dashboard to see upcoming sessions you can join to recertify.`;
      const container = new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### Training needed\n${body}`)
      );
      const dm = await member.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).then(() => true).catch(() => false);
      await SessionTrainReminder.create({
        guildId, discordId: member.id, dayKey,
        lastPassAt: lastPassAt ? new Date(lastPassAt) : null,
        remindedAt: new Date(), delivered: dm,
      }).catch(() => null);
      if (dm) sent++;
    }
    console.log(`[SessionTrainings] session-start reminders sent: ${sent}`);
  } catch (err) {
    console.error('[SessionTrainings] failed:', err.message);
  } finally {
    running = false;
  }
}

module.exports = { runSessionTrainingReminders };
