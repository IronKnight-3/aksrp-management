const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  lastPostedAt: { type: Date, default: new Date(0) } 
});

module.exports = mongoose.model('MarketplaceConfig', schema);