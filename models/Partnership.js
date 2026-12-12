const mongoose = require('mongoose');

const partnershipSchema = new mongoose.Schema({
  guildId: {
    type: String,
    default: null,
    index: true
  },
  partnershipId: {
    type: String,
    required: true,
    unique: true
  },
  messageId: {
    type: String,
    required: true,
    unique: true
  },
  channelId: {
    type: String,
    required: true
  },
  logMessageId: {
    type: String,
    default: null
  },
  logChannelId: {
    type: String,
    default: null
  },
  representativeId: {
    type: String,
    required: true
  },
  managerId: {
    type: String,
    default: null
  },
  serverName: {
    type: String,
    required: true
  },
  advertisementText: {
    type: String,
    required: true
  }
}, { timestamps: true });

module.exports = mongoose.model('Partnership', partnershipSchema);
