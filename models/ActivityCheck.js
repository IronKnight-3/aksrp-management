const mongoose = require('mongoose');

const activityCheckSchema = new mongoose.Schema({
  messageId: String,
  channelId: String,
  guildId: String,
  roleId: String,
  initiatorId: String, 
  durationHours: Number,
  expiresAt: Date,
  participants: [String],
  ended: { type: Boolean, default: false }
});

activityCheckSchema.index({ ended: 1, expiresAt: 1 });

module.exports = mongoose.model('ActivityCheck', activityCheckSchema);