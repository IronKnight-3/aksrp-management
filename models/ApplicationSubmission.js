const mongoose = require('mongoose');

const applicationSubmissionSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  applicantId: { type: String, required: true },
  type: { type: String, enum: ['erlc_staff', 'discord_staff', 'partnership_manager'], required: true },
  answers: { type: mongoose.Schema.Types.Mixed, default: {} },
  questionIndex: { type: Number, default: 0 },
  status: { type: String, enum: ['in_progress', 'submitted', 'processing', 'ai_rejected', 'reviewed', 'abandoned', 'cancelled'], default: 'in_progress' },
  screening: { type: mongoose.Schema.Types.Mixed, default: null },
  verifiedRoblox: { type: mongoose.Schema.Types.Mixed, default: null },
  decision: { type: String, enum: ['approved', 'denied', null], default: null },
  reviewerId: { type: String, default: null },
  reviewReason: { type: String, default: null },
  reviewMessageId: { type: String, default: null },
  reviewChannelId: { type: String, default: null },
  ticketId: { type: String, default: null },
  ticketChannelId: { type: String, default: null },
  submittedAt: { type: Date, default: null },
  reviewedAt: { type: Date, default: null }
}, { timestamps: true });

applicationSubmissionSchema.index({ guildId: 1, applicantId: 1, status: 1 });
applicationSubmissionSchema.index({ guildId: 1, status: 1, submittedAt: -1 });

module.exports = mongoose.model('ApplicationSubmission', applicationSubmissionSchema);
