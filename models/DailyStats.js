const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true },
  dateString: { type: String, required: true }, // Format: YYYY-MM-DD
  messages: { type: Number, default: 0 },
  joins: { type: Number, default: 0 },
  vcMinutes: { type: Number, default: 0 }
});

schema.index({ guildId: 1, dateString: 1 }, { unique: true });

module.exports = mongoose.model('DailyStats', schema);