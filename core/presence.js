const { ActivityType, botState, client } = require('./shared');

// ── Rotating presence ────────────────────────────────────────────────────
// Discord's bot activity/presence text is plain text only — unlike every
// other place in this bot, it does NOT render custom server emoji tags
// (<:name:id>), so this is a deliberate, narrowly-scoped exception to the
// "no raw unicode emoji" rule: real Unicode emoji are the only kind that
// can actually display here at all.
//
// Paused automatically whenever staff manually set a status via
// /botconfig (see botState.rotatingPresenceEnabled) so this doesn't
// silently overwrite a deliberate choice on its next tick.
const PRESENCE_ROTATION_MS = 5 * 60 * 1000; // 5 minutes
let presenceRotationIndex = 0;

function buildPresenceOptions(guild) {
  return [
    { text: `🛡️ Monitoring ${guild.name}`, type: ActivityType.Watching },
    { text: `👥 ${guild.memberCount.toLocaleString()} Members`, type: ActivityType.Watching },
    { text: `✅ All Systems Operational`, type: ActivityType.Playing },
    { text: `🚔 ER:LC Support Systems`, type: ActivityType.Watching },
    { text: `🎫 Ticket System Active`, type: ActivityType.Watching },
    { text: `📋 Shifts & LOA Tracking`, type: ActivityType.Watching }
  ];
}

async function rotatePresence() {
  try {
    if (!botState.rotatingPresenceEnabled) return;
    if (!process.env.GUILD_ID) return;

    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(err => {
      console.error('[Presence] Could not fetch configured guild:', err.message);
      return null;
    });
    if (!guild) return;

    const options = buildPresenceOptions(guild);
    const next = options[presenceRotationIndex % options.length];
    presenceRotationIndex++;

    client.user.setActivity(next.text, { type: next.type });
  } catch (err) {
    console.error('Presence rotation fault:', err);
  }
}

module.exports = { PRESENCE_ROTATION_MS, rotatePresence };
