const mongoose = require('mongoose');

// One document per (guild, week) once that week's quota reminder batch has
// gone out — existence-checked before sending so a restart or multiple
// sweep ticks the same week never double-DMs everyone.
const shiftReminderLogSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  weekKey: { type: String, required: true }, // ISO date (YYYY-MM-DD) of that week's Monday
  sentCount: { type: Number, default: 0 },
  sentAt: { type: Date, default: Date.now }
});

shiftReminderLogSchema.index({ guildId: 1, weekKey: 1 }, { unique: true });

module.exports = mongoose.model('ShiftReminderLog', shiftReminderLogSchema);
