const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  targetUsername: { type: String, required: true },
  targetRobloxId: { type: String, required: true },
  alertType: { type: String, required: true },
  aiReason: { type: String, required: true },
  status: { type: String, default: 'pending' },
  messageId: { type: String, default: null },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('WatchdogAlert', schema);