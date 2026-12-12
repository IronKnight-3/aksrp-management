const mongoose = require('mongoose');

// One document per (guild, staff member) tracking their current consecutive
// streak of shift-quota-met weeks, for the automatic quota-based promotion
// system (see utils/autoPromotion.js). Updated once per member per week,
// during the same weekly rollover sweep that posts the quota summary in
// index.js — never more than once per week per person, guarded by
// lastWeekKey so a duplicate pass over an already-counted week is a no-op.
const staffQuotaStreakSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true },

  streak: { type: Number, default: 0 },

  // The last ISO week (Monday date, YYYY-MM-DD) this streak was updated
  // for — prevents double-counting the same week twice.
  lastWeekKey: { type: String, default: null }
});

staffQuotaStreakSchema.index({ guildId: 1, discordId: 1 }, { unique: true });

module.exports = mongoose.model('StaffQuotaStreak', staffQuotaStreakSchema);
