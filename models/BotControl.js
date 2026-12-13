const mongoose = require('mongoose');

// Shared with the dashboard API (same collection): the server owner edits
// this document from Administration → Bot Control / Discord tabs, and the
// bot enforces it in core/interactions/index.js (see utils/botControl.js).
const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  disabledCommands: { type: [String], default: [] },
  disabledSystems: { type: [String], default: [] },
  disabledTicketTypes: { type: [String], default: [] },
  maintenance: {
    enabled: { type: Boolean, default: false },
    eta: { type: String, default: '' },
    message: { type: String, default: '' }
  },
  raidMode: {
    active: { type: Boolean, default: false },
    since: { type: Number, default: null },
    by: { type: String, default: null },
    reason: { type: String, default: null }
  },
  applications: {
    enabled: { type: Boolean, default: true },
    disabledTypes: { type: [String], default: [] }
  },
  joinLock: {
    locked: { type: Boolean, default: false },
    priorLevel: { type: Number, default: null }
  },
  updatedBy: { type: String, default: null },
  updatedAt: { type: Date, default: Date.now },
  // Stamped by utils/botControl.touchBotHeartbeat every 60s while the bot
  // runs; the dashboard status page reads it to show real bot liveness.
  botHeartbeatAt: { type: Date, default: null },
  // Deploy identity stamped at startup (core/ready.js) for the dashboard
  // Bot Control tab: which commit is running + when this process booted.
  botVersion: { type: String, default: null },
  botStartedAt: { type: Date, default: null },
  // Sequential build counter, incremented once per boot in core/ready.js.
  // The dashboard version is derived from it ("1.<seq>") because the
  // hosting panel cannot resolve a git commit at runtime.
  botBuildSeq: { type: Number, default: 0 },
  // Web-changelog Discord relay watermark (utils/changelogRelay.js):
  // stamped the first time the relay poll runs. Only entries whose
  // publish event (publishedAt || createdAt) is after this are posted
  // to Discord, so flipping the relay on never floods the channel
  // with the pre-existing changelog history.
  changelogRelayInitializedAt: { type: Date, default: null }
});

module.exports = mongoose.model('BotControl', schema);
