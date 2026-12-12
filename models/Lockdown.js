const mongoose = require('mongoose');
const LockdownSchema = new mongoose.Schema({
  channelId: { type: String, required: true, unique: true },
  overwrites: { type: Array, required: true }
});
module.exports = mongoose.model('Lockdown', LockdownSchema);