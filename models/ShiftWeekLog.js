const mongoose = require('mongoose');

// One document per (guild, week) once that week's quota summary has been
// posted to the shift log channel. Existence-checked before posting so a
// bot restart mid-week (or several ticks landing on the same rollover)
// never double-posts the same week's summary.
const shiftWeekLogSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  weekKey: { type: String, required: true }, // ISO date (YYYY-MM-DD) of that week's Monday
  postedAt: { type: Date, default: Date.now }
});

shiftWeekLogSchema.index({ guildId: 1, weekKey: 1 }, { unique: true });

module.exports = mongoose.model('ShiftWeekLog', shiftWeekLogSchema);
