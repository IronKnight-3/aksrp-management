const mongoose = require('mongoose');

const automodCaseSchema = new mongoose.Schema({
  caseId:         { type: String, required: true, unique: true },
  userId:         { type: String, required: true },
  channelId:      { type: String, required: true },
  messageId:      { type: String }, // the alert panel message, in the automod log channel
  messageContent: { type: String, required: true },
  category:       { type: String, required: true },
  severity:       { type: String, required: true },
  reasoning:      { type: String },
  proposedAction: { type: String, required: true },
  finalAction:    { type: String },
  status:         { type: String, enum: ['pending', 'approved', 'dismissed'], default: 'pending' },
  actionedBy:     { type: String },
  // Whether the quarantine role was applied when this case was flagged
  // (hate speech/racism and NSFW solicitation, per utils/automod.js's
  // QUARANTINE_CATEGORIES). Tracked here rather than re-derived from
  // category at resolution time so approve/dismiss knows definitively
  // whether there's a quarantine role to clean up.
  quarantined:    { type: Boolean, default: false },
  // The member's full role list (minus @everyone and managed roles)
  // captured at the moment they were quarantined, so it can be restored
  // exactly once the case is approved or dismissed. Empty if quarantine
  // wasn't applied, or if the member had no roles to begin with.
  preQuarantineRoles: { type: [String], default: [] },
  timestamp:      { type: Date, default: Date.now }
});

module.exports = mongoose.model('AutomodCase', automodCaseSchema);