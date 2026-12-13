const mongoose = require('mongoose');

// Web Developers granted via the dashboard (Administration → Web
// Control). The dashboard API owns this collection (same loose shape:
// {guildId, discordId, addedBy, createdAt}); the bot only reads it so
// /about can list the developers by name. Model name MUST stay
// 'WebDeveloper' so both sides land on the same collection.
const webDeveloperSchema = new mongoose.Schema({}, { strict: false });

module.exports = mongoose.models.WebDeveloper || mongoose.model('WebDeveloper', webDeveloperSchema);
