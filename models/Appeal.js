const mongoose = require('mongoose');

// Discord appeals filed from the dashboard (/appeals). The dashboard API
// writes this same collection (model name must stay 'Appeal' so both sides
// land on the 'appeals' collection); the bot only reads/updates the
// review fields when a reviewer clicks Approve/Deny on the appeal-log
// message (see utils/appealsReview.js). strict:false because the API owns
// the field shape - the bot just flips status/reviewedBy/reviewedAt/
// reviewNote.
const appealSchema = new mongoose.Schema({}, { strict: false });

module.exports = mongoose.models.Appeal || mongoose.model('Appeal', appealSchema);
