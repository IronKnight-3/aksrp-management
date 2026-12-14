const mongoose = require('mongoose');
const WatchdogAlert = require('../models/WatchdogAlert');
const Verification = require('../models/Verification');
const erlc = require('./erlc');
const watchdog = require('./watchdog');

// Teleport/exploit detection from per-minute map position samples
// (MapSample points written by the API sampler: {n, x, z, t}).
// A player is only flagged when the full pattern fits: present in
// four consecutive samples, essentially still the minute BEFORE the
// jump, a huge displacement in one interval, and essentially still
// again the minute AFTER landing. That still→jump→still pattern is a
// teleport; still→jump→still is NOT how driving/sprinting looks
// (fast players keep moving the next minute), and requiring all four
// samples (with no unspawned (0,0) sentinel points) keeps spawn-ins
// from flagging. Displacement alone can't separate a minute of fast
// driving from a teleport, so the before/after stillness is what
// makes this usable. Tunable via env:
//   TELEPORT_MIN_JUMP (default 3000 units per minute of gap)
//   TELEPORT_PREV_MAX  (default 250 units - before/after movement ceiling)
// Alerts dedupe 1h per player and escalate Warn → Kick → Ban over 7 days
// like other watchdog alerts. Nothing is punished automatically.
// Staff-role holders (incl. trainers) are IMMUNE - they :tp to users.
const MapSample = mongoose.models.MapSample
  || mongoose.model('MapSample', new mongoose.Schema({}, { strict: false }));

const MIN_JUMP = Math.max(300, Math.floor(Number(process.env.TELEPORT_MIN_JUMP) || 3000));
const PREV_MAX = Math.max(50, Math.floor(Number(process.env.TELEPORT_PREV_MAX) || 250));
const DEDUPE_MS = 60 * 60 * 1000;

const _idCache = new Map(); // username → {id, at}
async function resolveUsernameId(username) {
  const hit = _idCache.get(username);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.id;
  const r = await erlc.resolveRobloxUsername(username).catch(() => null);
  const id = r?.id || null;
  if (id) _idCache.set(username, { id, at: Date.now() });
  if (_idCache.size > 500) _idCache.clear();
  return id;
}

// Staff legitimately :tp to users in-game, so anyone holding a staff
// role (ER:LC staff/senior tiers, moderation/high-mod tiers, or the
// trainer role) - or linked via Verification to such a Discord
// account - is immune from teleport flags.
async function immuneStaffRoleIds(guild) {
  const ids = new Set();
  try {
    const { getGuildConfig } = require('./guildConfig');
    const cfg = await getGuildConfig(guild.id).catch(() => null);
    for (const arr of [cfg?.roles?.erlcStaffRoles, cfg?.roles?.erlcSeniorStaffRoles, cfg?.roles?.moderationRoles, cfg?.roles?.highModRoles]) {
      for (const id of arr || []) ids.add(String(id));
    }
  } catch { /* fall through to trainer constant */ }
  try {
    const trainerId = require('./training').STAFF_TRAINER_ROLE_ID;
    if (trainerId) ids.add(String(trainerId));
  } catch { /* ignore */ }
  return ids;
}
async function isImmuneStaff(guild, robloxId, immuneRoles) {
  if (!immuneRoles.size) return false;
  const vers = await Verification.find({ robloxId: String(robloxId) }).select('discordId').lean().catch(() => []);
  for (const v of vers || []) {
    const discordId = String(v.discordId || '');
    if (!discordId) continue;
    if (discordId === guild.ownerId) return true;
    const member = guild.members.cache.get(discordId) || await guild.members.fetch(discordId).catch(() => null);
    if (member?.roles?.cache?.some((r) => immuneRoles.has(r.id))) return true;
  }
  return false;
}

function pointMap(sample) {
  const m = new Map();
  for (const p of sample?.points || []) {
    if (p?.n && typeof p.x === 'number' && typeof p.z === 'number') m.set(String(p.n).toLowerCase(), p);
  }
  return m;
}
const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
// ER:LC reports unspawned/in-menu players at exactly (0, 0) - movement
// to or from that sentinel is a spawn-in, never a jump.
const isOrigin = (p) => p && p.x === 0 && p.z === 0;

let running = false;
async function pollTeleportWatch(client) {
  if (running || mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    const guilds = process.env.GUILD_ID
      ? [client.guilds.cache.get(process.env.GUILD_ID)].filter(Boolean)
      : [...client.guilds.cache.values()];
    for (const guild of guilds) {
      try {
        await checkGuild(client, guild);
      } catch (err) {
        console.error(`[TeleportWatch] ${guild.name}: sweep failed:`, err.message);
      }
    }
  } finally {
    running = false;
  }
}

async function checkGuild(client, guild) {
  // Four newest samples: [newest, landed, before, beforeBefore]. The
  // jump interval (before → landed) is evaluated once it has a sample
  // on each side, so stillness before AND after can both be checked.
  const samples = await MapSample.find({ guildId: guild.id }).sort({ at: -1 }).limit(4).lean().catch(() => []);
  if (!samples || samples.length < 4) return;
  const [newest, landed, before, beforeBefore] = samples;
  const t = (s) => new Date(s.at).getTime();
  const gapJumpMs = t(landed) - t(before);
  const gaps = [t(newest) - t(landed), gapJumpMs, t(before) - t(beforeBefore)];
  if (gaps.some((g) => !g || g <= 0 || g > 3 * 60 * 1000)) return; // stale/broken window - stillness evidence unreliable
  const minJump = MIN_JUMP * Math.max(1, gapJumpMs / 60000); // longer gaps legitimately cover more ground
  const newestMap = pointMap(newest);
  const landedMap = pointMap(landed);
  const beforeMap = pointMap(before);
  const beforeBeforeMap = pointMap(beforeBefore);

  const candidates = [];
  for (const [nameKey, p1] of landedMap.entries()) {
    const p0 = newestMap.get(nameKey);
    const p2 = beforeMap.get(nameKey);
    const p3 = beforeBeforeMap.get(nameKey);
    if (!p0 || !p2 || !p3) continue; // must be present throughout - spawn-ins/leavers are never flagged
    if (isOrigin(p1) || isOrigin(p2)) continue; // jump to/from the unspawned (0,0) sentinel
    const jump = dist(p2, p1);
    if (jump < minJump) continue;
    const beforeDist = dist(p3, p2);
    if (beforeDist > PREV_MAX) continue; // was already moving - plausibly driving/flying
    const afterDist = dist(p1, p0);
    if (afterDist > PREV_MAX) continue; // kept moving after - fast travel, not a teleport landing
    candidates.push({ name: p1.n, from: p2, to: p1, jump: Math.round(jump), prevDist: Math.round(beforeDist), afterDist: Math.round(afterDist) });
  }
  if (!candidates.length) return;
  candidates.sort((a, b) => b.jump - a.jump);

  const immuneRoles = await immuneStaffRoleIds(guild).catch(() => new Set());
  let posted = 0;
  for (const c of candidates) {
    if (posted >= 5) break;
    const targetId = await resolveUsernameId(c.name);
    if (!targetId) continue;
    if (await isImmuneStaff(guild, targetId, immuneRoles)) continue; // staff :tp to users legitimately
    const dup = await WatchdogAlert.findOne({
      guildId: guild.id, targetRobloxId: targetId, alertType: 'Suspected Teleport', status: 'pending',
      createdAt: { $gte: new Date(Date.now() - DEDUPE_MS) },
    }).catch(() => null);
    if (dup) continue;
    const repeatWindowCount = await WatchdogAlert.countDocuments({
      guildId: guild.id, targetRobloxId: targetId,
      createdAt: { $gte: new Date(Date.now() - 7 * 86400000) },
    }).catch(() => 0);
    const suggestedPunishment = repeatWindowCount >= 2 ? 'Ban' : repeatWindowCount === 1 ? 'Kick' : 'Warn';
    const gapMin = Math.max(1, Math.round(gapJumpMs / 60000));
    const reason = `Moved ${c.jump} units in ~${gapMin} min after moving only ${c.prevDist} units the minute before and ${c.afterDist} units the minute after (from x ${Math.round(c.from.x)}, z ${Math.round(c.from.z)} to x ${Math.round(c.to.x)}, z ${Math.round(c.to.z)}). Possible teleport/exploit - review the movement trail before acting.`;
    let alert;
    try {
      alert = await WatchdogAlert.create({
        guildId: guild.id,
        targetUsername: c.name,
        targetRobloxId: targetId,
        alertType: 'Suspected Teleport',
        aiReason: reason,
        recentKills: [],
        suggestedPunishment,
        repeatWindowCount,
        avatarEvidence: { kind: 'teleport', jump: c.jump, prevDist: c.prevDist, afterDist: c.afterDist, from: { x: Math.round(c.from.x), z: Math.round(c.from.z) }, to: { x: Math.round(c.to.x), z: Math.round(c.to.z) }, sampledAt: landed.at },
      });
    } catch (err) {
      console.error(`[TeleportWatch] ${guild.name}: alert create failed for ${c.name}:`, err.message);
      continue;
    }
    posted++;
    console.log(`[TeleportWatch] ${guild.name}: suspected-teleport alert for ${c.name} (${targetId}) - ${c.jump}u jump.`);
    await watchdog.postAvatarAlert(client, guild, alert, { title: 'Suspected Teleport', fullBodyUrl: null, flaggedAssets: [], repeatWindowCount, suggestedPunishment }).catch((err) => {
      console.error(`[TeleportWatch] ${guild.name}: alert post failed:`, err.message);
    });
  }
}

module.exports = { pollTeleportWatch };
