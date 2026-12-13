const mongoose = require('mongoose');

// Court cases are created/managed by the dashboard API (arrest ->
// case file -> hearing -> verdict); the bot only reads them for
// automation triggers (utils/automation.js). Loose schema on purpose.
const courtCaseSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  division: { type: String, default: 'le' },
  caseNumber: { type: String, default: null },
  defendantName: { type: String, default: '' },
  defendantRobloxId: { type: String, default: null },
  defendantDiscordId: { type: String, default: null },
  charges: { type: mongoose.Schema.Types.Mixed, default: [] },
  judgeId: { type: String, default: null },
  judgeName: { type: String, default: null },
  lawyerId: { type: String, default: null },
  lawyerName: { type: String, default: null },
  status: { type: String, default: 'filed' },
  hearingAt: { type: Date, default: null },
  evidence: { type: mongoose.Schema.Types.Mixed, default: [] },
  verdict: { type: mongoose.Schema.Types.Mixed, default: null },
  decidedAt: { type: Date, default: null },
  createdById: { type: String, default: null },
  createdByName: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

courtCaseSchema.index({ guildId: 1, status: 1 });

module.exports = mongoose.models.CourtCase || mongoose.model('CourtCase', courtCaseSchema);
