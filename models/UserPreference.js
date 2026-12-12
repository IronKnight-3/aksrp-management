const mongoose = require('mongoose');

// Personal settings set from the dashboard (⚙ Personal Settings page).
// The dashboard API writes this same collection (model name must stay
// 'UserPreference' so both sides land on the 'userpreferences' collection).
// Currently consumed by commands/afk.js (afkDefault); timezone /
// preferredName / active hours are read by the dashboard's Management →
// Sessions "best session times" calculation.
const userPreferenceSchema = new mongoose.Schema({
  discordId: { type: String, required: true, unique: true },
  discordUsername: { type: String, default: '' },
  timezone: { type: String, default: null }, // IANA name, e.g. 'Europe/Berlin'
  preferredName: { type: String, default: '' }, // what the bot should call them
  afkDefault: { type: String, default: '' }, // used by /afk when no reason is given
  activeStart: { type: Number, default: 10 }, // usual active window, local hour 0-23
  activeEnd: { type: Number, default: 22 }, // local hour 1-24 (may wrap overnight)
  updatedAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('UserPreference', userPreferenceSchema);
