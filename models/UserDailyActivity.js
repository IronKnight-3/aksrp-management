const mongoose = require('mongoose');

// Per-user daily Discord activity (messages + voice minutes), written by
// utils/activityTracker.js, read by the dashboard's Staff Activity tab.
const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  discordId: { type: String, required: true },
  dateString: { type: String, required: true }, // YYYY-MM-DD (UTC)
  messages: { type: Number, default: 0 },
  vcMinutes: { type: Number, default: 0 }
});

schema.index({ guildId: 1, discordId: 1, dateString: 1 }, { unique: true });

module.exports = mongoose.model('UserDailyActivity', schema);
