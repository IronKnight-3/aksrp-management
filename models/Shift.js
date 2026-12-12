const mongoose = require('mongoose');

// A single shift session, or a manual admin time adjustment.
//
// Weekly quota totals are computed by summing durationMs across every
// Shift document whose startedAt falls in the target week — including
// negative durationMs for admin "remove time" adjustments, so everything
// stays in one collection with one simple query instead of a separate
// ledger.
const shiftSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true },

  // 'active'  -> currently on duty
  // 'break'   -> currently on break (clock still running, but break time
  //              doesn't count toward on-duty duration)
  // 'ended'   -> finished; durationMs is final
  status: { type: String, enum: ['active', 'break', 'ended'], default: 'active' },

  startedAt: { type: Date, required: true },
  endedAt: { type: Date, default: null },

  // Set the moment a break begins; cleared (moved into totalBreakMs) the
  // moment it ends, whether by resuming or by the shift itself ending
  // while still on break.
  breakStartedAt: { type: Date, default: null },
  totalBreakMs: { type: Number, default: 0 },

  // Final on-duty duration (wall-clock time minus totalBreakMs), set once
  // status becomes 'ended'. For admin manual adjustments this is set
  // directly and never derived from timestamps.
  durationMs: { type: Number, default: 0 },

  // Where this record came from — lets /shift admin and reports tell real
  // sessions apart from manual corrections.
  source: { type: String, enum: ['discord', 'ingame', 'admin_add', 'admin_remove', 'admin_force_end'], default: 'discord' },

  // Populated when the shift was started/ended via the in-game :log
  // shift commands, so logs/reports can show the Roblox name too.
  robloxUsername: { type: String, default: null },

  // Populated when an admin force-ends someone's shift, or for manual
  // add/remove adjustments.
  adjustedBy: { type: String, default: null },
  adjustedReason: { type: String, default: null },

  // The message posted in the shift log channel for this session — kept so
  // transitions (break/resume/end) can edit the same message instead of
  // spamming a new one per action.
  logMessageId: { type: String, default: null },
  logChannelId: { type: String, default: null },

  // Consecutive ER:LC player-list polls (~15s apart) this person hasn't
  // been seen online in, while still clocked in. Reset to 0 the moment
  // they're seen again — only once this crosses a threshold do we treat
  // them as having actually left rather than a transient poll hiccup.
  offlineStrikes: { type: Number, default: 0 }
});

// Fast "does this user have an active/break shift right now" lookup, and
// fast weekly-total aggregation by guild+user+date range.
shiftSchema.index({ guildId: 1, discordId: 1, status: 1 });
shiftSchema.index({ guildId: 1, discordId: 1, startedAt: 1 });

module.exports = mongoose.model('Shift', shiftSchema);
