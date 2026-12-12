const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  dateKey: { type: String, required: true },
  status: { type: String, enum: ['running', 'completed', 'failed'], required: true },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
  error: { type: String, default: null }
});
schema.index({ guildId: 1, dateKey: 1 }, { unique: true });

module.exports = mongoose.model('ModerationRetentionRun', schema);
