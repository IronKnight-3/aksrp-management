const mongoose = require('mongoose');

const shiftQuotaInfractionLogSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  weekKey: { type: String, required: true },
  missNumber: { type: Number, required: true },
  infractionType: { type: String, enum: ['verbal_warning', 'warning', 'strike'], required: true },
  reason: { type: String, required: true },
  status: { type: String, enum: ['pending', 'processing', 'completed', 'failed'], default: 'pending' },
  caseNumber: { type: Number, default: null },
  lastError: { type: String, default: null },
  lockUntil: { type: Date, default: null }
}, { timestamps: true });

shiftQuotaInfractionLogSchema.index({ guildId: 1, userId: 1, weekKey: 1 }, { unique: true });
shiftQuotaInfractionLogSchema.index({ status: 1, lockUntil: 1 });

module.exports = mongoose.model('ShiftQuotaInfractionLog', shiftQuotaInfractionLogSchema);
