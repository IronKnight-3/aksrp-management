const mongoose = require('mongoose');

// One document per promotion issued via /promote. Primarily exists so the
// 7-day promotion cooldown (see utils/ranks.js HIGH_RANK_THRESHOLD_INDEX and
// commands/promote.js) can look up "when was this person last promoted?"
// without depending on Discord audit logs.
const promotionSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true }, // the person promoted

  oldRankId: { type: String, default: null },
  oldRankName: { type: String, default: null },
  newRankId: { type: String, required: true },
  newRankName: { type: String, required: true },

  promotedById: { type: String, required: true },
  reason: { type: String, required: true },
  notes: { type: String, default: null },

  // True when this promotion was pushed through despite an active 7-day
  // cooldown (only possible for Ownership/Directive Team and above).
  cooldownOverridden: { type: Boolean, default: false },

  // The announcement message posted in the promotion channel, if any -
  // lets /promotion void clean it up when a promotion gets reversed.
  announcementMessageId: { type: String, default: null },

  timestamp: { type: Date, default: Date.now }
});

// Fast "what's the last promotion for this person in this guild" lookup,
// which is exactly what the cooldown check needs.
promotionSchema.index({ guildId: 1, discordId: 1, timestamp: -1 });

module.exports = mongoose.model('Promotion', promotionSchema);
