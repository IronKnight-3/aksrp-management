const mongoose = require('mongoose');

// One document per staff request sent (manual or automatic). This is also
// the cooldown source of truth for utils/staffRequest.js's shared 15-minute
// rate limit — "shared" meaning a manual request and an automatic one draw
// from the same clock, not two independent ones.
const staffRequestSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  type: { type: String, enum: ['manual', 'automatic'], required: true },

  // Who ran /staff-request — null for automatic ones.
  initiatedById: { type: String, default: null },

  playerCount: { type: mongoose.Schema.Types.Mixed, default: null }, // number, or "Unknown" if ER:LC fetch failed
  staffOnDuty: { type: mongoose.Schema.Types.Mixed, default: null },
  messageId: { type: String, default: null },
  channelId: { type: String, default: null },

  timestamp: { type: Date, default: Date.now }
});

staffRequestSchema.index({ guildId: 1, timestamp: -1 });

module.exports = mongoose.model('StaffRequest', staffRequestSchema);
