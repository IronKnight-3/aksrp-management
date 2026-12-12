const mongoose = require('mongoose');

// ERLC in-game punishments — warnings, kicks, bans, and BOLOs (ban requests
// pending staff approval). Kept as its own collection, separate from the
// Discord-side ModCase model, since these originate from in-game commands
// against Roblox accounts rather than Discord moderation actions.
const erlcPunishmentSchema = new mongoose.Schema({
  punishmentId: { type: String, required: true, unique: true },
  guildId:      { type: String, required: true },
  type:         { type: String, enum: ['warning', 'kick', 'ban', 'bolo'], required: true },

  // The punished Roblox account.
  robloxUsername: { type: String, required: true },
  robloxId:        { type: String, default: null }, // null if username couldn't be resolved

  reason: { type: String, required: true },

  // Whoever typed the in-game command that created this entry.
  loggedByUsername: { type: String, required: true },
  loggedById:        { type: String, default: null },

  // 'active' for kicks/bans/warnings (logged immediately), 'pending' for a
  // freshly submitted BOLO awaiting approval, 'approved'/'denied' once a
  // BOLO is actioned, 'cleared' once wiped via /punishment clear.
  status: {
    type: String,
    enum: ['active', 'pending', 'processing', 'approved', 'denied', 'cleared'],
    default: 'active'
  },

  discordApproverId: { type: String, default: null }, // staff who approved/denied a BOLO
  clearedBy:          { type: String, default: null }, // Discord user who cleared this entry
  clearedAt:          { type: Date, default: null },

  timestamp: { type: Date, default: Date.now }
});

module.exports = mongoose.model('ErlcPunishment', erlcPunishmentSchema);
