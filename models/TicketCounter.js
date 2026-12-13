const mongoose = require('mongoose');

// A single document per guild holding the last-used ticket number.
// Incremented atomically via findOneAndUpdate({$inc}) in utils/tickets.js
// so two tickets opened at the same instant can never collide - a plain
// "count existing tickets + 1" approach would race under concurrent opens.
const ticketCounterSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },
  seq: { type: Number, default: 0 }
});

module.exports = mongoose.model('TicketCounter', ticketCounterSchema);
