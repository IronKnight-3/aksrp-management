const mongoose = require('mongoose');

// Lightweight message log written by utils/activityTracker.js and browsed
// from the dashboard's Administration → Discord tab. Text only, no embeds
// or attachments. NOTE: this records message content — keep access head-
// staff-only (the dashboard endpoint requires the Ownership tier).
const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  username: { type: String, default: null },
  channelId: { type: String, required: true },
  channelName: { type: String, default: null },
  content: { type: String, default: '' },
  createdAt: { type: Date, default: Date.now }
});

schema.index({ guildId: 1, createdAt: -1 });
schema.index({ guildId: 1, channelId: 1, createdAt: -1 });

module.exports = mongoose.model('MessageLog', schema);
