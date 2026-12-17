// Wrapper around the PRC (Police Roleplay Community) Private Server API,
// used by Emergency Response: Liberty County (ER:LC). Docs:
// https://apidocs.policeroleplay.community/
//
// Auth: every request needs a `server-key` header with your private
// server's API key. Get one from: in-game server settings -> ER:LC API.
//
// This bot runs as a single process across multiple Discord servers, and
// each server has its own ER:LC private server with its own API key - so
// the key can't be a single env var anymore. Every function here takes
// guildId as its first argument and resolves that guild's key via
// /config (GuildConfig.settings.erlcApiKey) instead.

const ERLC_BASE_URL = 'https://api.erlc.gg';
// Discord link buttons require HTTPS URLs. Roblox's games/start URL hands
// off to the Roblox app and carries the same placeId/launchData deep-link data.
const ERLC_QUICK_JOIN_URL = 'https://www.roblox.com/games/start?placeId=2534724415&launchData=%7B%22psCode%22%3A%22WxBCy%22%7D';

function buildJoinUrl() {
  return ERLC_QUICK_JOIN_URL;
}

async function resolveApiKey(guildId) {
  // Env first (same resolution order as sessionManagement/automation),
  // then the per-guild DB config - so ERLC_API_KEY in the bot env works
  // even when the guild's stored config has no key yet.
  const envKey = String(process.env.ERLC_API_KEY || process.env.ERLC_SERVER_KEY || '').trim();
  if (envKey) return envKey;
  if (!guildId) {
    const err = new Error('No guild context available - cannot resolve an ER:LC API key.');
    err.notConfigured = true;
    throw err;
  }
  const { getGuildConfig } = require('./guildConfig');
  const config = await getGuildConfig(guildId);
  const key = config.settings?.erlcApiKey;
  if (!key) {
    const err = new Error('No ER:LC API key configured for this server yet - an admin needs to run /config settings-set key:"ER:LC API Key".');
    err.notConfigured = true;
    throw err;
  }
  return key;
}

/**
 * Runs a raw command string against the private server, exactly as if typed
 * in-game by "virtual server management" - e.g. ":kick PlayerName",
 * ":m Server restarting soon", ":shutdown".
 */
async function sendCommand(guildId, command) {
  const key = await resolveApiKey(guildId);

  const response = await fetch(`${ERLC_BASE_URL}/v2/server/command`, {
    method: 'POST',
    headers: {
      'server-key': key,
      'Content-Type': 'application/json',
      'Accept': '*/*'
    },
    body: JSON.stringify({ command }),
    signal: AbortSignal.timeout(10000)
  });

  let data = null;
  try { data = await response.json(); } catch { /* some responses may not have a body */ }

  if (!response.ok) {
    const err = new Error(data?.message || `ER:LC API returned HTTP ${response.status}`);
    err.status = response.status;
    err.commandId = data?.commandId;
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      const dateDelay = Date.parse(retryAfter) - Date.now();
      err.retryAfterMs = Number.isFinite(seconds) ? seconds * 1000 : Math.max(0, dateDelay);
    }
    throw err;
  }

  return data; // { message: "..." }
}

/**
 * Fetches live server status. Pass e.g. { Players: true } to include the
 * current player list, { Staff: true } for online staff, etc. - all
 * optional per the API, kept off by default to keep responses small.
 */
async function getServerInfo(guildId, include = {}) {
  const key = await resolveApiKey(guildId);

  const params = new URLSearchParams();
  for (const [k, value] of Object.entries(include)) {
    if (value) params.set(k, 'true');
  }
  const query = params.toString() ? `?${params.toString()}` : '';

  // Hard timeout: a hung ER:LC request must never stall callers
  // (the watchdog loop awaits this every tick - one hang killed it
  // silently because the next tick was only scheduled afterwards).
  const response = await fetch(`${ERLC_BASE_URL}/v2/server${query}`, {
    headers: { 'server-key': key, 'Accept': '*/*' },
    signal: AbortSignal.timeout(10000)
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const err = new Error(data?.error || `ER:LC API returned HTTP ${response.status}`);
    err.status = response.status;
    err.raw = data;
    throw err;
  }

  return data; // { Name, OwnerId, CurrentPlayers, MaxPlayers, JoinKey, ...optional fields }
}

/**
 * Convenience wrapper around getServerInfo({ CommandLogs: true }) - returns
 * just the CommandLogs array: [{ Player: "Name:Id", Timestamp, Command }].
 * This captures every ':'-prefixed message typed in-game, whether or not
 * ER:LC itself recognizes it as a real command - which is what lets us
 * watch for our own custom ":log punish"/":log warning"/":log bolo" conventions alongside
 * real native commands like ":kick"/":ban".
 */
async function getCommandLogs(guildId) {
  const data = await getServerInfo(guildId, { CommandLogs: true });
  return data?.CommandLogs || [];
}

/**
 * Convenience wrapper around getServerInfo({ JoinLogs: true }) - returns
 * just the JoinLogs array: [{ Player: "Name:Id", Timestamp, Join: bool }].
 */
async function getJoinLogs(guildId) {
  const data = await getServerInfo(guildId, { JoinLogs: true });
  return data?.JoinLogs || [];
}

/**
 * Convenience wrapper around getServerInfo({ ModCalls: true }) - returns
 * just the ModCalls array. Each entry is expected to look like
 * { Caller: "Username:UserId", Moderator: "Username:UserId" | null,
 * Timestamp } per PRC's existing include-flag pattern (same shape family
 * as CommandLogs/JoinLogs above).
 *
 * NOTE: unlike the other wrappers on this page, this one isn't verified
 * against a live server - if "ModCalls" turns out to be named differently
 * in PRC's actual response, this is the only line that needs to change.
 * Check https://apidocs.policeroleplay.community/ if getPendingModCallCount
 * below always comes back 0.
 */
async function getModCalls(guildId) {
  const data = await getServerInfo(guildId, { ModCalls: true });
  return data?.ModCalls || [];
}

/**
 * Count of mod calls nobody has picked up yet. Deliberately not the raw
 * total from getModCalls - a call already claimed by a Moderator field
 * isn't "stacking up", so it's excluded from what utils/staffRequest.js
 * treats as the backlog needing more staff.
 */
async function getPendingModCallCount(guildId) {
  const calls = await getModCalls(guildId);
  return calls.filter(c => !c.Moderator).length;
}

/**
 * Resolves a Roblox username to { id, name } using Roblox's own public
 * username-lookup API (not part of the PRC/ERLC API). Returns null if the
 * username doesn't exist or the lookup fails - callers should degrade
 * gracefully (still log the punishment, just without a resolved ID/link).
 */
async function resolveRobloxUsername(username) {
  try {
    // Roblox rate-limits this endpoint; retry briefly before giving up so a
    // valid username isn't logged without its ID/profile link.
    for (let i = 0; i < 3; i++) {
      const response = await fetch('https://users.roblox.com/v1/usernames/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
        signal: AbortSignal.timeout(8000)
      }).catch(() => null);
      if (!response) return null;
      if ((response.status === 429 || response.status >= 500) && i < 2) { await new Promise((ok) => setTimeout(ok, 600 + i * 900)); continue; }
      const data = await response.json().catch(() => null);
      const match = data?.data?.[0];
      if (!match) return null;
      return { id: String(match.id), name: match.name };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Resolves a Roblox ID to its current username. Returns null on failure.
 */
async function resolveRobloxId(robloxId) {
  try {
    const response = await fetch(`https://users.roblox.com/v1/users/${robloxId}`, { signal: AbortSignal.timeout(8000) });
    const data = await response.json().catch(() => null);
    if (!data?.name) return null;
    return { id: String(robloxId), name: data.name };
  } catch {
    return null;
  }
}

module.exports = { sendCommand, getServerInfo, getCommandLogs, getJoinLogs, getModCalls, getPendingModCallCount, resolveRobloxUsername, resolveRobloxId, buildJoinUrl };
