const mongoose = require('mongoose');

const ticketSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  ticketNumber: { type: Number, required: true }, // global sequential number, see TicketCounter
  typeKey: { type: String, required: true },       // key into utils/tickets.js TICKET_TYPES

  channelId: { type: String, required: true },
  // The channel's name at creation time, kept even after the channel
  // itself gets deleted on close - used anywhere a ticket needs to be
  // referenced in text after the fact (e.g. rating logs), since a
  // <#channelId> mention just shows as a dead/unknown-channel link once
  // the channel is gone.
  channelName: { type: String, default: null },
  openerId: { type: String, required: true },
  openerUsername: { type: String, required: true },

  // 'open'    -> created, unclaimed
  // 'claimed' -> a staff member has claimed it
  // 'closed'  -> archived/deleted
  status: { type: String, enum: ['open', 'claimed', 'closed'], default: 'open' },

  // The original opening message - claim/unclaim edits this message in
  // place (status line + buttons) rather than posting new messages.
  openingMessageId: { type: String, default: null },
  escalatedMessageId: { type: String, default: null },

  claimedBy: { type: String, default: null },
  claimedAt: { type: Date, default: null },

  // Staff members granted send-permission in a claimed ticket via the
  // "request to speak" flow, so a restart doesn't lose track of who
  // currently has speaking rights.
  grantedSpeakers: { type: [String], default: [] },

  // Free-form answers from the opening modal (e.g. { description: "..." }
  // or, for Partnership Requests, { advertisement: "...", memberCount: "..." }).
  modalAnswers: { type: mongoose.Schema.Types.Mixed, default: {} },

  createdAt: { type: Date, default: Date.now },
  lastActivityAt: { type: Date, default: Date.now }, // bumped on every message sent in the channel - drives the 3-day auto-close

  closedAt: { type: Date, default: null },
  closedBy: { type: String, default: null },       // discordId, or 'auto' for the inactivity sweep
  closeReason: { type: String, default: null },

  transcript: { type: String, default: null },      // full plain-text transcript, saved at close
  transcriptDMed: { type: Boolean, default: false },

  rating: { type: Number, default: null },           // 1-5, from the post-close feedback DM
  ratedAt: { type: Date, default: null },

  // Staff-initiated scheduled close (/ticket closerequest) - separate from
  // the opener's button-based request-close flow. Cleared if cancelled.
  scheduledCloseAt: { type: Date, default: null },
  scheduledCloseReason: { type: String, default: null },
  scheduledCloseBy: { type: String, default: null },

  // General Support tickets get an AI-assist attempt before staff are
  // pinged - these track whether that's still pending (so the button
  // handlers and the fallback timeout don't double-process) and whether
  // staff have since been pinged in (either by "not resolved" or timeout).
  aiResolutionPending: { type: Boolean, default: false },
  aiEscalated: { type: Boolean, default: false },

  // Staff investigation tickets (see utils/infractions.js). The "opener" is
  // the person being investigated: they can see and talk in the channel but
  // cannot close it, approve/deny close requests, or have it auto-closed on
  // inactivity. Lifted when the investigation ends.
  restrictedOpener: { type: Boolean, default: false },

  // High Rank+ override (/ticket override-inactivity): while true this ticket
  // is skipped by the 3-day inactivity auto-close. Staff can still close it.
  inactivityOverride: { type: Boolean, default: false },
  inactivityOverrideBy: { type: String, default: null },
  inactivityOverrideAt: { type: Date, default: null },
  ticketPurpose: { type: String, default: null },
  infractionCase: { type: Number, default: null },
  extraViewerIds: { type: [String], default: [] }
});

ticketSchema.index({ guildId: 1, openerId: 1, status: 1 });
ticketSchema.index({ guildId: 1, channelId: 1 });
ticketSchema.index({ guildId: 1, ticketNumber: 1 }, { unique: true });

module.exports = mongoose.model('Ticket', ticketSchema);