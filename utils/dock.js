// Wrapper around the Dock API (https://docs.docksys.xyz). Requires the Dock
// bot to also be present in your Discord server — the API returns 403 if
// the bot/user isn't in the specified guild.
//
// The Dock API key and PID are per-guild now (each server that installs
// this bot has its own Dock setup) via /config settings-set, not env
// vars — an env var is one value for the whole process, not per guild.

const DOCK_BASE_URL = 'https://api.docksys.xyz';

async function resolveDockConfig(guildId) {
  if (!guildId) {
    const err = new Error('No guild context available — cannot resolve Dock config.');
    err.notConfigured = true;
    throw err;
  }
  const { getGuildConfig } = require('./guildConfig');
  const config = await getGuildConfig(guildId);
  const apiKey = config.settings?.dockApiKey;
  const pid = config.settings?.dockPid;
  if (!apiKey) {
    const err = new Error('No Dock API key configured for this server yet — an admin needs to run /config settings-set key:"Dock API Key".');
    err.notConfigured = true;
    throw err;
  }
  return { apiKey, pid };
}

/**
 * Looks up the Roblox account linked to a Discord user via Dock.
 * Returns { robloxId: string } if verified, or null if not verified/not found.
 */
async function lookupRobloxUser(guildId, discordUserId) {
  const { apiKey } = await resolveDockConfig(guildId);

  const url = new URL(`${DOCK_BASE_URL}/api/v1/public/discord-to-roblox`);
  url.searchParams.set('discordId', discordUserId);
  url.searchParams.set('guildId', guildId);

  const response = await fetch(url.toString(), {
    headers: { 'Authorization': `Bearer ${apiKey}` }
  });

  const data = await response.json().catch(() => null);

  if (response.status === 404) return null; // no Roblox account linked

  if (response.status === 429) {
    const err = new Error(data?.error || 'Rate limited by Dock API');
    err.status = 429;
    err.retryAfter = data?.retryAfter;
    throw err;
  }

  if (!response.ok) {
    const err = new Error(data?.error || `Dock API returned HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }

  return data?.data?.robloxId ? { robloxId: data.data.robloxId } : null;
}

/**
 * Creates a hosted verification session on Dock. Returns
 * { sid, verifyUrl, expiresAt, reusedExisting }. `pid` now resolves from
 * this guild's configured Dock PID (falls back to the explicit pid
 * argument if one's passed, for backward compatibility with any other
 * caller) rather than a single env var.
 */
async function createVerificationSession(pid, clientId, guildId) {
  const resolved = await resolveDockConfig(guildId);
  const effectivePid = resolved.pid || pid;
  if (!effectivePid) {
    const err = new Error('No Dock PID configured for this server yet — an admin needs to run /config settings-set key:"Dock PID".');
    err.notConfigured = true;
    throw err;
  }

  const response = await fetch(`${DOCK_BASE_URL}/api/v1/verify/session`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${resolved.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ pid: effectivePid, clientId, guildId })
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const err = new Error(data?.error || `Dock API returned HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }

  return data?.data || null;
}

/**
 * Checks a verification session's status. Pass waitSeconds (1-25) to
 * long-poll instead of returning instantly. Returns either
 * { status: 'pending'|'expired'|'cancelled' } or
 * { result: { discordId, robloxId, linkChanged, previousRobloxId } } if complete.
 */
async function getVerificationSessionStatus(guildId, sid, waitSeconds) {
  const { apiKey } = await resolveDockConfig(guildId);

  const url = new URL(`${DOCK_BASE_URL}/api/v1/verify/session/${sid}`);
  if (waitSeconds) url.searchParams.set('wait', String(waitSeconds));

  const response = await fetch(url.toString(), {
    headers: { 'Authorization': `Bearer ${apiKey}` }
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const err = new Error(data?.error || `Dock API returned HTTP ${response.status}`);
    err.status = response.status;
    throw err;
  }

  return data?.data || null;
}

module.exports = { lookupRobloxUser, createVerificationSession, getVerificationSessionStatus };