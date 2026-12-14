const mongoose = require('mongoose');

// Session votes (ER:LC session-start votes). One active vote per guild;
// the bot's /session vote command and the dashboard session panel both
// write here, and the bot's vote buttons read voters from this
// collection, so votes survive restarts and container/host filesystems
// (the old JSON-file store lost them whenever the bot redeployed).
const sessionVoteSchema = new mongoose.Schema({
  guildId: { type: String, required: true, index: true },
  sessionId: { type: String, required: true, unique: true, index: true },
  channelId: { type: String, default: '' },
  messageId: { type: String, default: '' },
  requiredVotes: { type: Number, default: 10 },
  voters: [{
    userId: { type: String },
    timestamp: { type: Number },
  }],
  active: { type: Boolean, default: true, index: true },
  // Role configuration from the dashboard (empty = bot defaults).
  // The vote embed/title/body themselves are presets in
  // modules-packages/sessionManagement.js and are not stored here.
  title: { type: String, default: '' },
  body: { type: String, default: '' },
  notificationRoleId: { type: String, default: '' },
  notificationRoleIds: [{ type: String }],
  createdById: { type: String, default: '' },
  createdByUsername: { type: String, default: '' },
}, { timestamps: true });

module.exports = mongoose.models.SessionVote || mongoose.model('SessionVote', sessionVoteSchema);
