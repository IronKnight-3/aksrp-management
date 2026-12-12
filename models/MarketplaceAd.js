const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  robloxId: { type: String, required: true },
  gamepassId: { type: String, required: true },
  adContent: { type: String, default: '' },
  giveawayPrize: { type: String, default: null },
  denyReason: { type: String, default: null },
  priority: { type: Boolean, default: false }, // <-- ADDED
  status: { type: String, enum: ['awaiting_dm', 'pending_review', 'queued', 'posted', 'denied', 'revoked'], default: 'awaiting_dm' },
  logMessageId: { type: String, default: null },
  queuedAt: { type: Date, default: Date.now },
  postedAt: { type: Date, default: null }
});

module.exports = mongoose.model('MarketplaceAd', schema);