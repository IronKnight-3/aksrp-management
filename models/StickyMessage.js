const mongoose = require('mongoose');

const StickyMessageSchema = new mongoose.Schema({
  channelId: { type: String, required: true, unique: true },
  title: { type: String, default: null },
  description: { type: String, required: true },
  upperBannerUrl: { type: String, default: null },
  lowerBannerUrl: { type: String, default: null },
  color: { type: Number, default: 0x3498DB },
  lastMessageId: { type: String, default: null }
});

module.exports = mongoose.model('StickyMessage', StickyMessageSchema);