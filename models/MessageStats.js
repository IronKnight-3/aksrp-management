const mongoose = require('mongoose');

const messageStatsSchema = new mongoose.Schema({
  userId:        { type: String, required: true },
  guildId:       { type: String, required: true },
  count:         { type: Number, default: 0 },
  lastMessageAt: { type: Date, default: Date.now }
});

messageStatsSchema.index({ userId: 1, guildId: 1 }, { unique: true });

module.exports = mongoose.model('MessageStats', messageStatsSchema);