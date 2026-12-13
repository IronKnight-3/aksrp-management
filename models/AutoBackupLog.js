const mongoose = require('mongoose');

// One document per (guild, day) once that day's automatic backup has run -
// existence-checked before writing so multiple sweep ticks in the same day
// (or a bot restart) never produce duplicate backups.
const autoBackupLogSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  dateKey: { type: String, required: true }, // UTC date, YYYY-MM-DD
  filename: { type: String, default: null },
  createdAt: { type: Date, default: Date.now }
});

autoBackupLogSchema.index({ guildId: 1, dateKey: 1 }, { unique: true });

module.exports = mongoose.model('AutoBackupLog', autoBackupLogSchema);
