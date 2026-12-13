const mongoose = require('mongoose');

// One document per bot boot (written in core/ready.js alongside the
// heartbeat version stamp). Powers the dashboard Bot Control deploy
// history and crash-loop detection (many boots, same commit, minutes
// apart). Read by the dashboard API as strict:false 'BotDeploy'.
const botDeploySchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  commit: { type: String, default: null },
  // Sequential build number + display label ("1.<seq>") for this boot.
  buildSeq: { type: Number, default: null },
  version: { type: String, default: null },
  startedAt: { type: Date, default: Date.now },
});

botDeploySchema.index({ guildId: 1, startedAt: -1 });

module.exports = mongoose.models.BotDeploy || mongoose.model('BotDeploy', botDeploySchema);
