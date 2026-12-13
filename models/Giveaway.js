const mongoose = require('mongoose');

const giveawaySchema = new mongoose.Schema({
  messageId: {
    type: String,
    required: true,
    unique: true
  },
  channelId: {
    type: String,
    required: true
  },
  guildId: {
    type: String
  },
  prize: {
    type: String,
    required: true
  },
  winnerCount: {
    type: Number,
    default: 1
  },
  endTime: {
    type: Date,
    required: true
  },
  entries: {
    type: [String],
    default: []
  },
  // Added: marks concluded giveaways without deleting them, so /reroll still works
  ended: {
    type: Boolean,
    default: false
  },
  hostId: {
    type: String
  },
  pingContent: {
    type: String,
    default: ''
  }
}, { timestamps: true });

giveawaySchema.index({ ended: 1, endTime: 1 });

module.exports = mongoose.model('Giveaway', giveawaySchema);