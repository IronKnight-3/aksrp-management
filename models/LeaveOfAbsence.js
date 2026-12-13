const mongoose = require('mongoose');

const loaSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true },

  reason: { type: String, required: true },
  days: { type: Number, required: true },

  // Set at request time - the LOA covers [startsAt, endsAt) regardless of
  // when a reviewer actually clicks Approve, so the window shown on the
  // approval embed matches what the requester sees in their DM.
  startsAt: { type: Date, required: true },
  endsAt: { type: Date, required: true },

  status: { type: String, enum: ['pending', 'approved', 'denied', 'cancelled'], default: 'pending' },

  requestedAt: { type: Date, default: Date.now },
  reviewerId: { type: String, default: null },
  reviewedAt: { type: Date, default: null },
  denyReason: { type: String, default: null },

  // The approval-request message in the LOA channel, so the Approve/Deny
  // buttons can be disabled/edited once a decision is made.
  requestChannelId: { type: String, default: null },
  requestMessageId: { type: String, default: null },

  // Stamped by utils/loa.remindEndingSoonLOAs once the ending-soon DM fires.
  reminderSentAt: { type: Date, default: null }
});

// Fast "is this person currently on an approved LOA" lookup.
loaSchema.index({ guildId: 1, discordId: 1, status: 1 });

module.exports = mongoose.model('LeaveOfAbsence', loaSchema);
