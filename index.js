// ─────────────────────────────────────────────────────────────────────────
// Bot entry point.
//
// This file used to hold the whole bot (~4,000 lines). It now only starts
// things up; the actual code lives in core/:
//
//   core/shared.js           client, database models, helpers used everywhere
//   core/timers.js           all the repeating background jobs (sweeps, backups, polls)
//   core/presence.js         rotating bot status
//   core/ready.js            what happens when the bot comes online
//   core/messageCreate.js    message handling (AFK, sticky, ER:LC webhook, prefix cmds)
//   core/interactions/       slash commands, buttons, select menus and modals
//   core/memberJoinLeave.js  member join / leave handling
//   core/antiNuke.js         anti-nuke watchdogs
//   core/serverLogs.js       server logging (edits, deletes, roles, channels...)
//   core/rankSyncAndLoa.js   ER:LC rank sync + LOA expiry
//   core/infractionSweep.js  ends staff suspensions when their time is up
//
// The order of the requires below matters: it is the order event listeners
// are registered in, exactly as in the old single file.
// ─────────────────────────────────────────────────────────────────────────
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { client, BOT_TOKEN, initIntegratedModules, mongooseConnection } = require('./core/shared');

require('./core/timers');
require('./core/ready');
require('./core/messageCreate');
require('./core/interactions');
require('./core/memberJoinLeave');
require('./core/antiNuke');
require('./core/serverLogs');
require('./core/rankSyncAndLoa');
require('./core/infractionSweep');

// client.login() hits Discord's network to authenticate, and container
// hosts (Wispbyte etc.) sometimes have DNS not fully warmed up yet at the
// exact moment the process starts — a transient `getaddrinfo EAI_AGAIN
// discord.com` here doesn't mean anything is actually wrong, it just means
// the lookup needs to be retried a few seconds later. Retrying beats
// crashing the whole bot over a one-off DNS blip.
async function loginWithRetry(token, attempt = 1) {
  const MAX_ATTEMPTS = 5;
  try {
    await client.login(token);
  } catch (err) {
    const isTransientDns = err?.code === 'EAI_AGAIN' || err?.cause?.code === 'EAI_AGAIN';
    if (isTransientDns && attempt < MAX_ATTEMPTS) {
      const delayMs = attempt * 5000; // 5s, 10s, 15s, 20s
      console.warn(`client.login() hit a transient DNS lookup failure (attempt ${attempt}/${MAX_ATTEMPTS}), retrying in ${delayMs / 1000}s...`);
      await new Promise(resolve => setTimeout(resolve, delayMs));
      return loginWithRetry(token, attempt + 1);
    }
    throw err;
  }
}

(async () => {
  try {
    await mongooseConnection;
  } catch (err) {
    console.error('Failed to connect to MongoDB; the bot will not start:', err);
    process.exit(1);
  }

  try {
    await initIntegratedModules();
  } catch (err) {
    // Module init genuinely failed (bad module code, bad config) — this is
    // a real bug, not a network blip, so it's still fatal, but now it's
    // labeled correctly instead of getting blamed on login errors below.
    console.error('Failed to initialize integrated modules:', err);
    process.exit(1);
  }

  try {
    await loginWithRetry(BOT_TOKEN);
  } catch (err) {
    console.error('Failed to log in to Discord:', err);
    process.exit(1);
  }
})();
