const mongoose = require('mongoose');

// Select-menu responses saved by the dashboard Embed Editor: picking an
// option shows its stored V2 components. The dashboard API writes this
// collection (model name must stay 'EmbedMenuResponse' so both sides land
// on 'embedmenuresponses'); the bot only reads it in
// core/interactions/selectMenus/embedMenuResponses.js.
const embedMenuResponseSchema = new mongoose.Schema({}, { strict: false });

module.exports = mongoose.models.EmbedMenuResponse || mongoose.model('EmbedMenuResponse', embedMenuResponseSchema);
