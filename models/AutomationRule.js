const mongoose = require('mongoose');

// Dashboard automation rules (Administration → Automations). Evaluated
// every minute by utils/automation.js in the bot; edited via the API.
// triggerType + triggerParams describe the polling trigger, actions is
// a mixed array: [{type:'message.channel'|'message.dm'|'role.add'|'role.remove', ...}]
const automationRuleSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  name: { type: String, default: 'Untitled rule' },
  enabled: { type: Boolean, default: true },
  triggerType: { type: String, required: true },
  triggerParams: { type: mongoose.Schema.Types.Mixed, default: {} },
  actions: { type: mongoose.Schema.Types.Mixed, default: [] },
  cooldownMinutes: { type: Number, default: 0 },
  lastFiredAt: { type: Date, default: null },
  fireCount: { type: Number, default: 0 },
  createdBy: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

automationRuleSchema.index({ guildId: 1, enabled: 1 });

module.exports = mongoose.models.AutomationRule || mongoose.model('AutomationRule', automationRuleSchema);
