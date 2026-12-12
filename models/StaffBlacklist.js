const mongoose = require('mongoose');

// People blacklisted from staff via a termination. Application reviews refuse to
// approve anyone with an active entry here (see utils/applicationWorkflow.js).
const staffBlacklistSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true },
  caseNumber: { type: Number, default: null },   // the termination case that created it
  reason: { type: String, default: null },
  issuedById: { type: String, required: true },
  active: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now },
  removedAt: { type: Date, default: null },
  removedById: { type: String, default: null }
});

staffBlacklistSchema.index({ guildId: 1, discordId: 1, active: 1 });

module.exports = mongoose.model('StaffBlacklist', staffBlacklistSchema);
