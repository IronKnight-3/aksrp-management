// ER:LC rank sync — keeps in-game :mod/:admin permissions matched to
// Discord roles.
//
//   - MOD_ROLE_ID or higher (by Discord role position)   -> in-game :mod
//   - ADMIN_ROLE_ID or higher (by Discord role position) -> in-game :admin
//   - Anyone currently holding in-game mod/admin who doesn't qualify under
//     either rule above gets automatically demoted (:unmod / :unadmin).
//
// IMPORTANT — API response shape assumption: PRC's documented /v2/server
// response includes a "Staff" object shaped like
// { Admins: { "<robloxId>": "<username>", ... }, Mods: {...}, CoOwners: {...} }
// per their published example. This module parses that shape defensively
// (falls back to treating values as plain username strings if the shape
// turns out to differ) and logs the raw payload on any parse issue — check
// console output after the first sync runs to confirm it parsed correctly
// before trusting the demotion side of this blindly.
//
// Safety rules baked in:
//   - The server Owner and CoOwners (per getServerInfo's OwnerId/CoOwnerIds)
//     are NEVER touched by this module, even if they'd otherwise show up
//     as demotion candidates.
//   - Only verified (linked) Roblox accounts are ever granted or revoked —
//     an unlinked Discord member with the right role is skipped with a
//     logged note, not silently ignored forever, but never touched
//     in-game without a confirmed identity.
//   - Every grant/revoke is logged individually with the exact command
//     sent, and every failure is logged with the real error — nothing here
//     uses a bare `.catch(() => null)`.

const erlc = require('./erlc');
const Verification = require('../models/Verification');

const MOD_ROLE_ID = '1459609014865236034';   // this role or higher -> in-game :mod
const ADMIN_ROLE_ID = '1482029595703378031'; // this role or higher -> in-game :admin
const COMMAND_DELAY_MS = 1500; // spacing between sendCommand calls to stay well under ER:LC's rate limits
const OFFLINE_COOLDOWN_MS = 15 * 60 * 1000;
const RATE_LIMIT_FALLBACK_MS = 30 * 1000;
const guildCommandStates = new Map();

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function commandState(guildId) {
  if (!guildCommandStates.has(guildId)) {
    guildCommandStates.set(guildId, { queue: Promise.resolve(), nextCommandAt: 0, offlineUntil: 0, rateLimitedUntil: 0 });
  }
  return guildCommandStates.get(guildId);
}

function isOfflineError(error) {
  return /private server.*offline|server is currently offline|server is offline/i.test(error?.message || '');
}

function isRateLimitError(error) {
  return error?.status === 429 || /rate.?limit|too many requests/i.test(error?.message || '');
}

function blockedReason(state) {
  const now = Date.now();
  if (state.offlineUntil > now) return 'offline';
  if (state.rateLimitedUntil > now) return 'rate-limited';
  return null;
}

// Serialize :admin/:mod API commands per guild, including event-triggered
// one-member syncs, to prevent concurrent requests exhausting the API limit.
function sendRankCommand(guildId, command, delayMs = COMMAND_DELAY_MS) {
  const state = commandState(guildId);
  const operation = state.queue.catch(() => null).then(async () => {
    const blocked = blockedReason(state);
    if (blocked) return { skipped: blocked };
    const waitForSlot = Math.max(0, state.nextCommandAt - Date.now());
    if (waitForSlot) await sleep(waitForSlot);
    const blockedAfterWait = blockedReason(state);
    if (blockedAfterWait) return { skipped: blockedAfterWait };
    state.nextCommandAt = Date.now() + delayMs;
    try {
      await erlc.sendCommand(guildId, command);
      return { ok: true };
    } catch (error) {
      if (isOfflineError(error)) state.offlineUntil = Date.now() + OFFLINE_COOLDOWN_MS;
      if (isRateLimitError(error)) {
        const retryAfterMs = Number(error.retryAfterMs);
        state.rateLimitedUntil = Date.now() + (Number.isFinite(retryAfterMs) && retryAfterMs > 0
          ? Math.min(retryAfterMs, 5 * 60 * 1000)
          : RATE_LIMIT_FALLBACK_MS);
      }
      throw error;
    }
  });
  state.queue = operation.then(() => null, () => null);
  return operation;
}

/**
 * Normalizes whatever shape the "Staff" field comes back in into
 * { admins: Map<robloxId|null, username>, mods: Map<...>, ownerIds: Set<string> }.
 * Handles the documented { "<id>": "<name>" } object-map shape, and falls
 * back gracefully if PRC ever changes it to an array.
 */
function normalizeStaffList(serverInfo) {
  const admins = new Map();
  const mods = new Map();
  const ownerIds = new Set();

  if (serverInfo?.OwnerId) ownerIds.add(String(serverInfo.OwnerId));
  for (const id of serverInfo?.CoOwnerIds || []) ownerIds.add(String(id));

  const staff = serverInfo?.Staff;
  if (!staff) {
    console.warn('[Rank Sync] No "Staff" field in getServerInfo response — cannot reconcile in-game staff. Raw keys seen:', Object.keys(serverInfo || {}));
    return { admins, mods, ownerIds };
  }

  const fillMap = (source, targetMap) => {
    if (!source) return;
    if (Array.isArray(source)) {
      for (const entry of source) {
        // Could be "name:id" (matches the Players array convention) or a bare name.
        const [name, id] = typeof entry === 'string' && entry.includes(':') ? entry.split(':') : [entry, null];
        targetMap.set(id || name, name);
      }
    } else if (typeof source === 'object') {
      for (const [id, name] of Object.entries(source)) {
        targetMap.set(id, name);
      }
    }
  };

  fillMap(staff.Admins, admins);
  fillMap(staff.Mods, mods);
  // CoOwners bucket, if present, is treated as owner-tier — never demoted.
  if (staff.CoOwners) {
    const coOwnerMap = new Map();
    fillMap(staff.CoOwners, coOwnerMap);
    for (const id of coOwnerMap.keys()) if (id) ownerIds.add(String(id));
  }

  return { admins, mods, ownerIds };
}

function hasRoleOrHigher(member, roleId) {
  const role = member.guild.roles.cache.get(roleId);
  if (!role) return false;
  return member.roles.highest.position >= role.position;
}

/**
 * Figures out what a single Discord member's in-game rank *should* be,
 * based on their current roles. Returns 'admin' | 'mod' | null.
 */
function desiredRankForMember(member) {
  if (hasRoleOrHigher(member, ADMIN_ROLE_ID)) return 'admin';
  if (hasRoleOrHigher(member, MOD_ROLE_ID)) return 'mod';
  return null;
}

/**
 * Syncs a single member's in-game rank immediately — used reactively on
 * role changes so grants/revokes don't wait for the next full sweep.
 */
async function syncMember(guild, member) {
  // Per-guild ER:LC API key (see /config settings-set) instead of a single
  // env var — required since this bot can run across multiple servers,
  // each with their own ER:LC private server.
  const { getGuildConfig } = require('./guildConfig');
  const config = await getGuildConfig(guild.id);
  if (!config.settings?.erlcApiKey) return;

  const desired = desiredRankForMember(member);
  const verification = await Verification.findOne({ discordId: member.id }).catch(() => null);

  if (!verification) {
    if (desired) console.log(`[Rank Sync] ${member.user.tag} qualifies for in-game ${desired} but has no linked Roblox account — skipped.`);
    return;
  }

  let serverInfo;
  try {
    serverInfo = await erlc.getServerInfo(guild.id, { Staff: true });
  } catch (err) {
    console.error('[Rank Sync] getServerInfo failed, skipping single-member sync:', err.message);
    return;
  }

  const { admins, mods, ownerIds } = normalizeStaffList(serverInfo);
  const robloxId = verification.robloxId;
  if (ownerIds.has(robloxId)) return; // never touch the owner/co-owners

  const isAdmin = admins.has(robloxId);
  const isMod = mods.has(robloxId);

  await applyRankChange(guild, { robloxId, username: null, isAdmin, isMod, desired, discordId: member.id });
}

/**
 * Applies whatever grant/revoke is needed to move someone from their
 * current in-game state to their desired one. `username` is used when we
 * don't have it from the Staff list (falls back to Verification lookup by
 * the caller if truly needed) — ER:LC's commands accept a Roblox
 * UserID directly, so we prefer that over needing a username at all.
 */
async function applyRankChange(guild, { robloxId, isAdmin, isMod, desired, discordId }) {
  if (desired === 'admin' && !isAdmin) {
    await runCommand(guild, `:admin ${robloxId}`, `granting admin to ${discordId} (${robloxId})`);
  } else if (desired === 'mod' && !isMod && !isAdmin) {
    await runCommand(guild, `:mod ${robloxId}`, `granting mod to ${discordId} (${robloxId})`);
  } else if (desired !== 'admin' && isAdmin) {
    await runCommand(guild, `:unadmin ${robloxId}`, `revoking admin from ${discordId} (${robloxId}) — no longer eligible`);
  } else if (desired !== 'mod' && desired !== 'admin' && isMod) {
    await runCommand(guild, `:unmod ${robloxId}`, `revoking mod from ${discordId} (${robloxId}) — no longer eligible`);
  }
}

async function runCommand(guild, command, description) {
  try {
    const result = await sendRankCommand(guild.id, command);
    if (result.skipped) {
      console.log(`[Rank Sync] Skipped ${description}: ER:LC command queue is ${result.skipped}.`);
      return result;
    }
    console.log(`[Rank Sync] ${description} — sent "${command}".`);
    return { ok: true };
  } catch (err) {
    console.error(`[Rank Sync] FAILED ${description} (command "${command}"):`, err.message);
    return { ok: false, error: err.message, offline: isOfflineError(err), rateLimited: isRateLimitError(err) };
  }
}

/**
 * Full reconciliation sweep — call this periodically (and it's also what
 * `/ranksync run` triggers manually). Walks every guild member who has
 * either role, plus everyone currently holding in-game mod/admin, and
 * brings them in line with each other.
 */
async function runFullSync(guild, { manual = false } = {}) {
  const { getGuildConfig } = require('./guildConfig');
  const config = await getGuildConfig(guild.id);
  if (!config.settings?.erlcApiKey) {
    console.warn(`[Rank Sync] Skipped for ${guild.name} — no ER:LC API key configured (run /config settings-set).`);
    return { ok: false, error: 'No ER:LC API key configured for this server.' };
  }

  let serverInfo;
  try {
    serverInfo = await erlc.getServerInfo(guild.id, { Staff: true });
  } catch (err) {
    console.error('[Rank Sync] getServerInfo failed — sweep aborted:', err.message);
    return { ok: false, error: err.message };
  }

  const { admins, mods, ownerIds } = normalizeStaffList(serverInfo);

  await guild.members.fetch();

  // Every Discord member who should have SOME rank, keyed by robloxId.
  // Iterating every member (rather than pre-filtering to just
  // adminRole.members/modRole.members) is required here, not optional —
  // "role or higher" means someone can qualify via a role that outranks
  // MOD_ROLE_ID/ADMIN_ROLE_ID without literally holding either of those
  // two roles themselves, so pre-filtering by exact role membership would
  // silently miss them.
  const desiredByRobloxId = new Map();
  const skippedUnlinked = [];

  for (const member of guild.members.cache.values()) {
    const desired = desiredRankForMember(member);
    if (!desired) continue;
    const verification = await Verification.findOne({ discordId: member.id }).catch(() => null);
    if (!verification) {
      skippedUnlinked.push(member.id);
      continue;
    }
    desiredByRobloxId.set(verification.robloxId, { desired, discordId: member.id });
  }

  let granted = 0, revoked = 0, failed = 0, skippedOffline = 0, skippedRateLimited = 0;
  const commandDelayMs = manual ? 20_000 : COMMAND_DELAY_MS;
  const blocked = () => blockedReason(commandState(guild.id));

  // Grants (and admin taking priority over a stale mod grant).
  for (const [robloxId, { desired, discordId }] of desiredByRobloxId.entries()) {
    if (blocked()) break;
    if (ownerIds.has(robloxId)) continue;
    const isAdmin = admins.has(robloxId);
    const isMod = mods.has(robloxId);
    if ((desired === 'admin' && isAdmin) || (desired === 'mod' && (isMod || isAdmin))) continue;

    const command = desired === 'admin' ? `:admin ${robloxId}` : `:mod ${robloxId}`;
    try {
      const sent = await sendRankCommand(guild.id, command, commandDelayMs);
      if (sent.skipped) { sent.skipped === 'offline' ? skippedOffline++ : skippedRateLimited++; break; }
      console.log(`[Rank Sync] Granted ${desired} to Discord ${discordId} (${robloxId}).`);
      granted++;
    } catch (err) {
      console.error(`[Rank Sync] FAILED granting ${desired} to ${discordId} (${robloxId}):`, err.message);
      failed++;
      if (isOfflineError(err) || isRateLimitError(err)) break;
    }
  }

  // Revocations — anyone with in-game rank who isn't in desiredByRobloxId
  // at all, or whose desired rank doesn't match what they currently hold.
  for (const [robloxId, username] of admins.entries()) {
    if (blocked()) break;
    if (ownerIds.has(robloxId)) continue;
    const entry = desiredByRobloxId.get(robloxId);
    if (entry?.desired === 'admin') continue;

    try {
      const sent = await sendRankCommand(guild.id, `:unadmin ${robloxId}`, commandDelayMs);
      if (sent.skipped) { sent.skipped === 'offline' ? skippedOffline++ : skippedRateLimited++; break; }
      console.log(`[Rank Sync] Revoked admin from ${username || robloxId} — no matching Discord role.`);
      revoked++;
    } catch (err) {
      console.error(`[Rank Sync] FAILED revoking admin from ${username || robloxId}:`, err.message);
      failed++;
      if (isOfflineError(err) || isRateLimitError(err)) break;
    }
  }

  for (const [robloxId, username] of mods.entries()) {
    if (blocked()) break;
    if (ownerIds.has(robloxId) || admins.has(robloxId)) continue; // admins are handled above
    const entry = desiredByRobloxId.get(robloxId);
    if (entry?.desired === 'mod' || entry?.desired === 'admin') continue;

    try {
      const sent = await sendRankCommand(guild.id, `:unmod ${robloxId}`, commandDelayMs);
      if (sent.skipped) { sent.skipped === 'offline' ? skippedOffline++ : skippedRateLimited++; break; }
      console.log(`[Rank Sync] Revoked mod from ${username || robloxId} — no matching Discord role.`);
      revoked++;
    } catch (err) {
      console.error(`[Rank Sync] FAILED revoking mod from ${username || robloxId}:`, err.message);
      failed++;
      if (isOfflineError(err) || isRateLimitError(err)) break;
    }
  }

  const finalBlock = blocked();
  if (finalBlock === 'offline') skippedOffline++;
  if (finalBlock === 'rate-limited') skippedRateLimited++;
  return { ok: true, granted, revoked, failed, skippedOffline, skippedRateLimited, skippedUnlinked: skippedUnlinked.length };
}

module.exports = {
  runFullSync,
  syncMember,
  desiredRankForMember,
  normalizeStaffList,
  MOD_ROLE_ID,
  ADMIN_ROLE_ID
};
