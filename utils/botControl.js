const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { getDeveloperIds, developerCan } = require('./developerAccess');

let BotControl;
try {
  BotControl = require('../models/BotControl');
} catch (e) {
  BotControl = mongoose.models.BotControl || mongoose.model('BotControl', new mongoose.Schema({}, { strict: false }));
}

// Mirrors BOT_CONTROL_SYSTEMS in the dashboard API. `commands` = slash
// command names, `prefixes` = component/modal custom_id prefixes.
const SYSTEMS = {
  tickets: { label: 'Tickets', commands: ['ticket'], prefixes: ['ticket_'] },
  marketplace: { label: 'Marketplace & Ads', commands: ['marketplace', 'ad'], prefixes: ['mp_'] },
  sessions: { label: 'Sessions', commands: [], prefixes: ['session_'] },
  watchdog: { label: 'Watchdog (AI automod)', commands: [], prefixes: ['watchdog_'] },
  erlc: { label: 'ER:LC Tools', commands: ['erlc-command', 'erlc-info'], prefixes: ['erlc_'] },
  giveaways: { label: 'Giveaways', commands: ['giveaway'], prefixes: ['giveaway_'] },
  applications: { label: 'Applications & Partners', commands: ['partner'], prefixes: ['application_', 'app_'] },
  suggestions: { label: 'Suggestions', commands: ['suggestion'], prefixes: ['suggestion_'] },
  activities: { label: 'Activity Checks', commands: ['activity-check', 'activity-graph', 'activity-report'], prefixes: ['activitycheck_', 'activity_'] },
  // Staff management (infractions, promotions, LOA, requests) - separate
  // from moderation so a rank can be given one without the other.
  staff: { label: 'Staff Management', commands: ['infract', 'infraction', 'infraction-wipe', 'autoinfractions', 'promote', 'promotion', 'loa', 'staff-request', 'hr-approval', 'mod-stats', 'reset-modstats', 'feedback'], prefixes: ['infraction_', 'promotion_', 'hr_approval_', 'loa_', 'staff_request_'] },
  announcements: { label: 'Announcements', commands: ['announcement'], prefixes: ['ann_'] },
};

const CACHE_TTL_MS = 30000;
const cache = new Map(); // guildId -> { doc, fetchedAt }

function normalise(doc) {
  return {
    disabledCommands: Array.isArray(doc?.disabledCommands) ? doc.disabledCommands : [],
    disabledSystems: Array.isArray(doc?.disabledSystems) ? doc.disabledSystems : [],
    disabledTicketTypes: Array.isArray(doc?.disabledTicketTypes) ? doc.disabledTicketTypes : [],
    maintenance: {
      enabled: !!doc?.maintenance?.enabled,
      eta: doc?.maintenance?.eta || '',
      message: doc?.maintenance?.message || '',
    },
    // Keep by/reason even when inactive: antiraid uses `by` to tell an
    // explicit human toggle (dashboard/bot command) from the auto write.
    raidMode: {
      active: !!doc?.raidMode?.active,
      since: doc?.raidMode?.active ? (doc.raidMode.since || null) : null,
      by: doc?.raidMode?.by || null,
      reason: doc?.raidMode?.reason || null,
    },
    joinLock: doc?.joinLock || { locked: false, priorLevel: null },
    applications: {
      enabled: doc?.applications?.enabled !== false,
      disabledTypes: Array.isArray(doc?.applications?.disabledTypes) ? doc.applications.disabledTypes : [],
    },
  };
}

function emptyControl() {
  return {
    disabledCommands: [], disabledSystems: [], disabledTicketTypes: [],
    maintenance: { enabled: false, eta: '', message: '' },
    raidMode: { active: false, since: null, by: null, reason: null },
    joinLock: { locked: false, priorLevel: null },
    applications: { enabled: true, disabledTypes: [] },
  };
}

// Cached read (30s). Never throws - DB down means "no restrictions".
async function getBotControl(guildId) {
  if (!guildId) return emptyControl();
  const hit = cache.get(guildId);
  if (hit && Date.now() - hit.fetchedAt < CACHE_TTL_MS) return hit.doc;
  if (mongoose.connection.readyState !== 1) return hit?.doc || emptyControl();
  try {
    const doc = await BotControl.findOne({ guildId }).lean();
    const normalised = normalise(doc);
    cache.set(guildId, { doc: normalised, fetchedAt: Date.now() });
    return normalised;
  } catch (err) {
    console.error('[BotControl] fetch failed:', err.message);
    return hit?.doc || emptyControl();
  }
}

// Synchronous cached read (may be stale by up to the TTL, or empty on a
// cold cache). Used where an async fetch isn't possible (ticket panel).
function getCachedBotControl(guildId) {
  return cache.get(guildId)?.doc || null;
}

async function refreshBotControl(guildId) {
  cache.delete(guildId);
  return getBotControl(guildId);
}

// Persist a dashboard/bot raid toggle so both sides see the same state.
async function setRaidModeDb(guildId, active, by, reason) {
  if (mongoose.connection.readyState !== 1) return;
  try {
    await BotControl.findOneAndUpdate(
      { guildId },
      {
        $set: {
          raidMode: { active, since: active ? Date.now() : null, by: by || null, reason: reason || null },
          updatedAt: new Date(),
        },
      },
      { upsert: true }
    );
    await refreshBotControl(guildId);
  } catch (err) {
    console.error('[BotControl] setRaidMode failed:', err.message);
  }
}

// Liveness heartbeat for the dashboard status page: stamps botHeartbeatAt
// on the shared BotControl doc. Deliberately does NOT touch updatedAt (so
// Bot Control edits keep their own audit timing). Never throws.
// Short git commit of the running code, for deploy stamps (/debug +
// the dashboard Bot Control tab). Tries the git CLI first (with
// safe.directory, since Wispbyte may run as a different user than the
// repo owner - plain `git rev-parse` fails there with "dubious
// ownership"), then falls back to reading .git directly.
function readCommitFromGitDir(gitDir) {
  try {
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0, 7) || null;
    const ref = head.slice(4).trim();
    const bases = [gitDir];
    try {
      const cd = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
      if (cd) bases.push(path.resolve(gitDir, cd));
    } catch {}
    for (const base of bases) {
      const loose = path.join(base, ref);
      if (fs.existsSync(loose)) {
        const v = fs.readFileSync(loose, 'utf8').trim();
        if (v) return v.slice(0, 7);
      }
    }
    for (const base of bases) {
      const packed = path.join(base, 'packed-refs');
      if (fs.existsSync(packed)) {
        const line = fs.readFileSync(packed, 'utf8').split('\n').find(l => l.endsWith(' ' + ref));
        if (line) return line.slice(0, 7);
      }
    }
    return null;
  } catch {
    return null;
  }
}

// Walk up from this file looking for .git (handles the repo root, a
// worktree where .git is a file pointing at the real gitdir, and
// panels that run the bot from a subdirectory).
function findCommitManually() {
  let dir = path.join(__dirname, '..');
  for (let i = 0; i < 5; i++) {
    const dot = path.join(dir, '.git');
    try {
      if (fs.existsSync(dot)) {
        if (fs.statSync(dot).isDirectory()) {
          const v = readCommitFromGitDir(dot);
          if (v) return v;
        } else {
          const m = fs.readFileSync(dot, 'utf8').match(/^gitdir:\s*(.+)$/m);
          if (m) {
            const v = readCommitFromGitDir(path.resolve(dir, m[1].trim()));
            if (v) return v;
          }
        }
      }
    } catch {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

let commitWarned = false;
function resolveBotCommit() {
  const root = path.join(__dirname, '..');
  // 0. Deploy-stamped file (panel deploy step can write it while a git
  //    checkout still exists, even if .git is stripped at runtime).
  try {
    const stamped = fs.readFileSync(path.join(root, '.bot-commit'), 'utf8').trim().split(/\s+/)[0];
    if (stamped && stamped !== 'unknown') return stamped.slice(0, 64);
  } catch {}
  const errors = [];
  // 1. git CLI (quoted safe.directory so sh can't glob-expand the *).
  for (const cmd of ["git -c safe.directory='*' rev-parse --short=7 HEAD", 'git rev-parse --short=7 HEAD']) {
    try {
      const out = require('child_process').execSync(cmd, { cwd: root, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out;
    } catch (e) {
      errors.push(`${cmd.slice(0, 30)}: ${String(e.message || e).split('\n')[0].slice(0, 140)}`);
    }
  }
  // 2. Manual .git read, walking up from this file.
  const manual = findCommitManually();
  if (manual) return manual;
  if (!commitWarned) {
    commitWarned = true;
    console.warn(`[BotControl] Git commit unavailable on this host - only the optional hash suffix is missing; the sequential build version (1.1.x) still stamps correctly. Tried .bot-commit, git CLI and .git walking up from ${root}. Errors: ${errors.join(' | ') || 'none'}.`);
  }
  return 'unknown';
}

// Dashboard version label: three-part 1.1.x, where x is the sequential
// build counter (one increment per boot, stored in Mongo as
// botBuildSeq), with the git commit appended as a short suffix when the
// host can resolve one. A full dashboard wipe resets botBuildSeq to 0,
// so the next bot restart starts again at 1.1.1. Guaranteed
// non-"unknown" after the first boot. This is the ONLY place the label
// is built - boot log, heartbeat/dashboard, /debug and /about all read it.
function buildVersionLabel(seq, commit) {
  const short = commit && commit !== 'unknown' ? String(commit).slice(0, 7) : null;
  if (typeof seq === 'number' && seq > 0) {
    const label = `1.1.${seq}`;
    return short ? `${label} (${short})` : label;
  }
  return short || 'unknown';
}

async function touchBotHeartbeat(guildId, extras) {
  if (!guildId || mongoose.connection.readyState !== 1) return;
  try {
    const $set = { botHeartbeatAt: new Date() };
    if (extras?.botVersion) $set.botVersion = String(extras.botVersion).slice(0, 64);
    if (extras?.botStartedAt) $set.botStartedAt = extras.botStartedAt;
    if (typeof extras?.botBuildSeq === 'number') $set.botBuildSeq = extras.botBuildSeq;
    await BotControl.updateOne({ guildId }, { $set }, { upsert: true });
  } catch (err) {
    console.error('[BotControl] heartbeat failed:', err.message);
  }
}

function systemForCommand(commandName) {
  for (const [key, def] of Object.entries(SYSTEMS)) {
    if (def.commands.includes(commandName)) return { key, label: def.label };
  }
  return null;
}

function systemForCustomId(customId) {
  if (!customId) return null;
  for (const [key, def] of Object.entries(SYSTEMS)) {
    if (def.prefixes.some(p => customId.startsWith(p))) return { key, label: def.label };
  }
  return null;
}

// The gate used by core/interactions/index.js. Returns null to allow, or
// { kind: 'maintenance' | 'command' | 'system', control, name?, label? }.
// The server owner always bypasses. Autocomplete is never blocked (it
// can't be replied to) - typing a disabled command just won't run.
// Panel sync (hash-guarded, fire-and-forget): whenever the gate runs and
// the dashboard toggled application/ticket-type disables, re-render the
// Discord panels. This runs from the interaction gate itself so panel sync
// works even if core/timers.js is an older copy without the sync loops.
const _panelSyncHashes = new Map();
async function maybeSyncPanels(guild, control) {
  if (!guild || !control) return;
  const prev = _panelSyncHashes.get(guild.id) || {};
  const appHash = JSON.stringify(control.applications || {});
  if (prev.app !== appHash) {
    _panelSyncHashes.set(guild.id, { ...(_panelSyncHashes.get(guild.id) || {}), app: appHash });
    try { const { refreshApplicationPanel } = require('./applicationWorkflow'); await refreshApplicationPanel(guild); }
    catch (e) { console.error('[BotControl] application panel sync failed:', e.message); }
  }
  const ticketHash = JSON.stringify({ t: control.disabledTicketTypes || [], s: (control.disabledSystems || []).includes('tickets') });
  const cur = _panelSyncHashes.get(guild.id) || {};
  if (cur.ticket !== ticketHash) {
    _panelSyncHashes.set(guild.id, { ...cur, ticket: ticketHash });
    try { const { refreshTicketPanel } = require('./tickets'); await refreshTicketPanel(guild); }
    catch (e) { console.error('[BotControl] ticket panel sync failed:', e.message); }
  }
}

async function getBlockReason(interaction) {
  if (!interaction?.guild) return null;
  if (typeof interaction.isAutocomplete === 'function' && interaction.isAutocomplete()) return null;
  const control = await getBotControl(interaction.guild.id);
  maybeSyncPanels(interaction.guild, control).catch(() => null);
  if (interaction.user?.id && interaction.guild.ownerId && interaction.user.id === interaction.guild.ownerId) return null;
  // Developers only bypass the bot-control gate if their rank allows it:
  // maintenance mode needs botcontrol access, and each disabled command or
  // system is checked against the area it belongs to further below.
  const devUserId = interaction.user?.id;
  const isDev = devUserId && (await getDeveloperIds()).has(String(devUserId));
  const devCanBotControl = isDev && (await developerCan(devUserId, 'botcontrol'));
  if (control.maintenance.enabled) {
    if (devCanBotControl) return null;
    return { kind: 'maintenance', control };
  }

  if (typeof interaction.isChatInputCommand === 'function' && interaction.isChatInputCommand()) {
    const name = interaction.commandName;
    const sys = systemForCommand(name);
    // A developer whose rank covers this area keeps access even when it is
    // disabled - otherwise the gate applies to them like anyone else.
    const devAllowed = isDev && (!sys || (await developerCan(devUserId, sys.key)));
    if (devAllowed) return null;
    if (control.disabledCommands.includes(name)) return { kind: 'command', control, name };
    if (sys && control.disabledSystems.includes(sys.key)) return { kind: 'system', control, ...sys };
    return null;
  }

  const customId = interaction.customId || null;
  if (customId) {
    const sys = systemForCustomId(customId);
    if (isDev && (!sys || (await developerCan(devUserId, sys.key)))) return null;
    if (sys && control.disabledSystems.includes(sys.key)) return { kind: 'system', control, ...sys };
  }
  return null;
}

function maintenanceLines(control) {
  const m = control?.maintenance || {};
  const lines = [
    `### <:hazard:1516053028258451456> Bot-server maintenance in progress`,
    `-# Scheduled maintenance`,
  ];
  if (m.eta) lines.push('', `**Estimated return:** ${m.eta}`);
  if (m.message) lines.push('', m.message);
  lines.push('', 'Commands and panels are paused while we work on the bot. Please try again a little later - the server owner can still use everything.');
  return lines.join('\n');
}


// Applications open/closed state (Administration → Bot Control). Master
// switch off = everything closed; disabledTypes closes individual teams
// (erlc_staff / discord_staff / partnership_manager). The bot greys those
// panel buttons out (see utils/applicationWorkflow.js refreshApplicationPanel,
// driven from core/timers.js) and refuses to start closed applications.
const APPLICATION_TYPE_KEYS = ['erlc_staff', 'discord_staff', 'partnership_manager'];
function applicationOpen(control, type) {
  const apps = control?.applications;
  if (!apps) return true;
  if (apps.enabled === false) return false;
  return !(Array.isArray(apps.disabledTypes) && apps.disabledTypes.includes(type));
}
async function isApplicationOpen(guildId, type) {
  const control = await getBotControl(guildId);
  return applicationOpen(control, type);
}

module.exports = {
  SYSTEMS,
  getBotControl,
  getCachedBotControl,
  refreshBotControl,
  setRaidModeDb,
  touchBotHeartbeat,
  resolveBotCommit,
  buildVersionLabel,
  getBlockReason,
  maintenanceLines,
  systemForCommand,
  systemForCustomId,
  APPLICATION_TYPE_KEYS,
  maybeSyncPanels,
  applicationOpen,
  isApplicationOpen,
};
