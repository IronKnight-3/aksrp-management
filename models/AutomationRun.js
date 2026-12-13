const mongoose = require('mongoose');

// One document per (rule, dedupeKey) fire — the engine checks this
// before executing so each triggering event fires a rule exactly once
// (a created ticket, a specific unclaimed ticket, an ending LOA, ...).
const automationRunSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  ruleId: { type: String, required: true },
  dedupeKey: { type: String, required: true },
  firedAt: { type: Date, default: Date.now },
});

automationRunSchema.index({ ruleId: 1, dedupeKey: 1 }, { unique: true });
automationRunSchema.index({ guildId: 1, firedAt: -1 });

module.exports = mongoose.models.AutomationRun || mongoose.model('AutomationRun', automationRunSchema);
