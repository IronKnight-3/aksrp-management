const mongoose = require('mongoose');

// Shared with the dashboard API (same collection, created there as
// `ChangelogEntry` with a loose schema). The web changelog lives at
// /changelog; utils/changelogRelay.js watches published entries and
// mirrors each new one into the Discord changelog channel exactly
// once, stamping the discordRelay* fields below. strict:false so
// fields written by the API (and future fields) pass through, and
// timestamps:false because the API owns createdAt/updatedAt itself.
const schema = new mongoose.Schema({
  title: { type: String, default: '' },
  body: { type: String, default: '' },
  tag: { type: String, default: 'update' },
  pinned: { type: Boolean, default: false },
  published: { type: Boolean, default: true },
  publishedAt: { type: Date, default: null },
  createdBy: { type: String, default: null },
  discordChannelId: { type: String, default: null },
  discordMessageId: { type: String, default: null },
  discordRelayedAt: { type: Date, default: null },
  discordRelaySyncedAt: { type: Date, default: null },
  discordRelayClaimedAt: { type: Date, default: null },
  discordRelayClaimId: { type: String, default: null },
  discordRelayNextRetryAt: { type: Date, default: null },
  discordRelayError: { type: String, default: null }
}, { strict: false, timestamps: false });

schema.index({ published: 1, discordRelayedAt: 1, createdAt: -1 });
schema.index({ published: 1, updatedAt: -1 });

module.exports = mongoose.models.ChangelogEntry || mongoose.model('ChangelogEntry', schema);
