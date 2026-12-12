const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  submitterId: { type: String, required: true },
  command: { type: String, required: true }, // 'hint' or 'shutdown'
  reason: { type: String, required: true },
  status: { type: String, default: 'pending' }, // pending, approved, denied
  messageId: { type: String, default: null },
  createdAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('HRApproval', schema);