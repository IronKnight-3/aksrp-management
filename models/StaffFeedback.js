const mongoose = require('mongoose');

const StaffFeedbackSchema = new mongoose.Schema({
  feedbackId: { type: String, required: true, unique: true },
  staffId: { type: String, required: true },
  // Kept for anti-abuse tracking/audit only — never rendered in the public
  // feedback embed. Feedback is anonymous by design so people are honest
  // instead of worried about retaliation.
  submitterId: { type: String, required: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  note: { type: String, required: true },
  messageId: { type: String, default: null },
  channelId: { type: String, default: null },
  timestamp: { type: Date, default: Date.now }
});

module.exports = mongoose.model('StaffFeedback', StaffFeedbackSchema);
