const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  submitterId: { type: String, required: true },
  reportedRobloxId: { type: String, required: true },
  reportedRobloxName: { type: String, required: true },
  reason: { type: String, required: true },
  evidence: { type: String, required: true },
  status: { type: String, default: 'pending' },
  staffMessageId: { type: String }
});

module.exports = mongoose.model('PlayerReport', schema);