// ── Staff suspension expiry sweep ───────────────────────────────────────────
// Every minute, ends any staff suspension whose time is up: hands the staff
// roles back, re-grants in-game ER:LC permissions, and DMs the person. Because
// the end time lives in the database, a suspension still ends on schedule
// across bot restarts (an overdue one is picked up on the next pass).
const { client, mongoose } = require('./shared');
const infractions = require('../utils/infractions');

setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;
    await infractions.sweepExpiredSuspensions(client, guild);
  } catch (e) {
    console.error('Suspension expiry sweep fault:', e);
  }
}, 60000); // every minute
