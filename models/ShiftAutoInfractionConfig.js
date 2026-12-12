const mongoose = require('mongoose');

// weeklyQuotaMs / trainerWeeklyQuota / exemptUserIds are edited from the
// dashboard's Administration → Quotas tab and honoured by core/timers.js
// (weekly sweep + Friday reminder), utils/shiftQuotaEnforcement.js and
// utils/shifts.js. Defaults (2h/week, 1 training) match the old constants.
const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  enabled: { type: Boolean, default: true },
  weeklyQuotaMs: { type: Number, default: 2 * 60 * 60 * 1000 },
  trainerWeeklyQuota: { type: Number, default: 1 },
  exemptUserIds: { type: [String], default: [] }
});

module.exports = mongoose.model('ShiftAutoInfractionConfig', schema);