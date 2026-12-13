const mongoose = require('mongoose');

// Staff infraction appeals filed from the dashboard staff panel
// (/staff): staff pick one of their own active infractions (only
// appealable 2+ weeks after it was issued) and explain why it should
// be lifted. The dashboard API owns the write/review side (Management
// tab - approve lifts the infraction through the shared ending flow,
// deny leaves it as-is). Model name must stay 'StaffInfractionAppeal'
// so both sides share the 'staffinfractionappeals' collection.
const staffInfractionAppealSchema = new mongoose.Schema({}, { strict: false });

module.exports = mongoose.models.StaffInfractionAppeal || mongoose.model('StaffInfractionAppeal', staffInfractionAppealSchema);
