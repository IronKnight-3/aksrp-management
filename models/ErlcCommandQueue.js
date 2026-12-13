const mongoose = require('mongoose');

// Shared with the dashboard API (same collection — model name must stay
// 'ErlcCommandQueue' on both sides). The API queues ER:LC commands here
// and the bot executes them from its own IP, because ER:LC only authorizes
// allowlisted IPs to run commands (api.erlc.gg/server-owners) and the
// dashboard API's host IP is not the allowlisted one. See
// utils/erlcCommandQueue.js (processor) and the API's runErlcCommand.
const erlcCommandQueueSchema = new mongoose.Schema({}, { strict: false });
erlcCommandQueueSchema.index({ guildId: 1, status: 1, createdAt: 1 });

module.exports = mongoose.models.ErlcCommandQueue || mongoose.model('ErlcCommandQueue', erlcCommandQueueSchema);
