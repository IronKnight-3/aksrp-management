const mongoose = require('mongoose');

const traineeResultSchema = new mongoose.Schema({
  traineeId: { type: String, required: true },
  signedUpAt: { type: Date, default: Date.now },
  result: { type: String, enum: ['pass', 'fail', null], default: null },
  scores: {
    driving: { type: Number, default: null },
    spag: { type: Number, default: null },
    modcallHandling: { type: Number, default: null },
    professionalism: { type: Number, default: null }
  },
  checklist: { type: Map, of: Boolean, default: undefined },
  trainerNotes: { type: String, default: '' },
  resultSubmittedAt: { type: Date, default: null }
}, { _id: false });

const staffTrainingSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  trainingId: { type: String, required: true, unique: true },
  trainerId: { type: String, required: true },
  channelId: { type: String, required: true },
  messageId: { type: String, default: null },
  startAt: { type: Date, required: true },
  capacity: { type: Number, required: true, min: 1 },
  attendees: { type: [traineeResultSchema], default: [] },
  status: { type: String, enum: ['announced', 'completed', 'cancelled', 'expired'], default: 'announced' },
  completedAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  // Web-managed visibility + per-training quiz gate (shared with the
  // dashboard API's loose schema; declared here so bot saves don't
  // strip them under strict mode).
  visibleToTrainees: { type: Boolean, default: true },
  visibleAt: { type: Date, default: null },
  quizOpen: { type: Boolean, default: false },
  quizOpenedAt: { type: Date, default: null }
}, { timestamps: true });

staffTrainingSchema.index({ guildId: 1, trainerId: 1, status: 1, startAt: -1 });
staffTrainingSchema.index({ guildId: 1, trainerId: 1, 'attendees.traineeId': 1, startAt: -1 });
staffTrainingSchema.index({ guildId: 1, trainerId: 1, startAt: 1, completedAt: 1 });

module.exports = mongoose.model('StaffTraining', staffTrainingSchema);
