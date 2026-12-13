const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  targetUsername: { type: String, required: true },
  targetRobloxId: { type: String, required: true },
  alertType: { type: String, required: true },
  aiReason: { type: String, required: true },
  status: { type: String, default: 'pending' },
  messageId: { type: String, default: null },
  recentKills: { type: [String], default: [] },
  suggestedPunishment: { type: String, default: null },
  repeatWindowCount: { type: Number, default: 0 },
  avatarEvidence: { type: mongoose.Schema.Types.Mixed, default: null },
  linkedTicketNumber: { type: Number, default: null },
  linkedChannelId: { type: String, default: null },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('WatchdogAlert', schema);