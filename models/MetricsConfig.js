const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  totalVC: { type: String, default: null },
  humanVC: { type: String, default: null },
  botVC: { type: String, default: null },
  boostVC: { type: String, default: null }
});

module.exports = mongoose.model('MetricsConfig', schema);