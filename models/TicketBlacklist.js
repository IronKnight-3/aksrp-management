const mongoose = require('mongoose');

const ticketBlacklistSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true },
  reason: { type: String, default: null },
  blacklistedBy: { type: String, required: true },
  blacklistedAt: { type: Date, default: Date.now }
});

ticketBlacklistSchema.index({ guildId: 1, discordId: 1 }, { unique: true });

module.exports = mongoose.model('TicketBlacklist', ticketBlacklistSchema);
