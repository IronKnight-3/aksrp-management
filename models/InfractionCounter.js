const mongoose = require('mongoose');

// One document per guild holding the last infraction case number handed
// out. Incremented atomically so two infractions issued at the same moment
// can never get the same case number.
const infractionCounterSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  seq: { type: Number, default: 0 }
});

module.exports = mongoose.model('InfractionCounter', infractionCounterSchema);
