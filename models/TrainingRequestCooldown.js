const mongoose = require('mongoose');

const trainingRequestCooldownSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  userId: { type: String, required: true },
  lastRequestedAt: { type: Date, required: true }
}, { timestamps: true });

trainingRequestCooldownSchema.index({ guildId: 1, userId: 1 }, { unique: true });

module.exports = mongoose.model('TrainingRequestCooldown', trainingRequestCooldownSchema);
