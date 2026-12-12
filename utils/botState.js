// Small shared state object — avoids a circular require between index.js
// and command files that need to read live bot state (like /ping showing
// the last anti-nuke trigger). Anything reading this should treat it as
// read-only; only index.js writes to it.
module.exports = {
  lastAntiNukeTrigger: null, // { type: string, detail: string, timestamp: number } | null
  raidMode: {
    active: false,
    since: null,        // timestamp raid mode was activated
    triggeredBy: null,  // 'auto' or a staff user mention, for display
    reason: null
  },
  // Set to false by /botconfig when staff manually set the bot's activity,
  // so the automatic rotation (see index.js) doesn't silently clobber a
  // deliberate manual choice on its next 5-minute tick.
  rotatingPresenceEnabled: true
};