const mongoose = require('mongoose');
const WatchdogAlert = require('../models/WatchdogAlert');
const Verification = require('../models/Verification');
const erlc = require('./erlc');
const watchdog = require('./watchdog');

// Teleport/exploit detection from per-minute map position samples
// (MapSample points written by the API sampler: {n, x, z, t}).
// A player who was standing/slow in the previous interval and then
// appears a long way away in the next one is flagged as a suspected
// teleport for staff review - blatant jumps only, since a minute of
// legit driving covers real distance. Tunable via env:
//   TELEPORT_MIN_JUMP (default 1500 units)
//   TELEPORT_PREV_MAX  (default 250 units - previous-interval movement ceiling)
// Alerts dedupe 1h per player and escalate Warn → Kick → Ban over 7 days
// like other watchdog alerts. Nothing is punished automatically.
// Staff-role holders (incl. trainers) are IMMUNE - they :tp to users.
const MapSample = mongoose.models.MapSample
  || mongoose.model('MapSample', new mongoose.Schema({}, { strict: false }));

const MIN_JUMP = Math.max(300, Math.floor(Number(process.env.TELEPORT_MIN_JUMP) || 1500));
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
  const samples = await MapSample.find({ guildId: guild.id }).sort({ at: -1 }).limit(3).lean().catch(() => []);
  if (!samples || samples.length < 2) return;
  const [cur, prev, prev2] = samples;
  const gapMs = new Date(cur.at).getTime() - new Date(prev.at).getTime();
  if (!gapMs || gapMs > 3 * 60 * 1000) return; // stale samples - not a sweepable window
  const curMap = pointMap(cur);
  const prevMap = pointMap(prev);
  const prev2Map = prev2 ? pointMap(prev2) : null;

  const candidates = [];
  for (const [nameKey, p] of curMap.entries()) {
    const pp = prevMap.get(nameKey);
    if (!pp) continue;
    const jump = dist(pp, p);
    if (jump < MIN_JUMP) continue;
    let prevDist = null;
    if (prev2Map) {
      const p2 = prev2Map.get(nameKey);
      if (p2) prevDist = dist(p2, pp);
    }
    if (prevDist !== null && prevDist > PREV_MAX) continue; // was already moving fast - plausibly driving
    candidates.push({ name: p.n, from: pp, to: p, jump: Math.round(jump), prevDist: prevDist !== null ? Math.round(prevDist) : null });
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
    const gapMin = Math.max(1, Math.round(gapMs / 60000));
    const reason = `Moved ${c.jump} units in ~${gapMin} min${c.prevDist !== null ? ` after moving only ${c.prevDist} units the previous interval` : ''} (from x ${Math.round(c.from.x)}, z ${Math.round(c.from.z)} to x ${Math.round(c.to.x)}, z ${Math.round(c.to.z)}). Possible teleport/exploit - review the movement trail before acting.`;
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
        avatarEvidence: { kind: 'teleport', jump: c.jump, prevDist: c.prevDist, from: { x: Math.round(c.from.x), z: Math.round(c.from.z) }, to: { x: Math.round(c.to.x), z: Math.round(c.to.z) }, sampledAt: cur.at },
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
