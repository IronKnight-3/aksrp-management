const mongoose = require('mongoose');

const afkSchema = new mongoose.Schema({
  userId: {
    type: String,
    required: true,
    unique: true
  },
  guildId: {
    type: String,
    required: true
  },
  reason: {
    type: String,
    default: 'AFK'
  },
  mentions: {
    type: [
      new mongoose.Schema({
        userId: { type: String, required: true },
        messageUrl: { type: String, required: true },
        timestamp: { type: Date, default: Date.now }
      }, { _id: false })
    ],
    default: []
  },
  timestamp: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Afk', afkSchema);