// Idle on-duty detection: staff who are clocked in on a shift and
// in-game but have not moved for 10+ minutes get flagged once per
// idle episode to management in the watchdog channel. Polls ER:LC
// player positions every 60s; movement is measured on Location
// X/Z with a small epsilon for jitter. State is in-memory (resets
// on bot restart - a rejoining staffer simply restarts their timer).
const { ContainerBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder } = require('discord.js');
const Shift = require('../models/Shift');
const Verification = require('../models/Verification');
const erlc = require('./erlc');
const { getGuildConfig } = require('./guildConfig');

const IDLE_MS = 10 * 60 * 1000;
const MOVE_EPSILON = 2;
const POLL_MS = 60 * 1000;
const USERNAME_CACHE_MS = 5 * 60 * 1000;
const DEFAULT_WATCHDOG_CHANNEL_ID = '1579531681126424676';

const tracked = new Map(); // discordId -> { x, z, lastMovedAt, flagged, username }
const usernameCache = new Map(); // robloxId -> { username, at }
let running = false;

async function resolveWatchdogChannel(client, guild) {
  let channelId = null;
  try {
    const config = await getGuildConfig(guild.id);
    channelId = config?.channels?.watchdogChannelId || config?.channels?.watchdogChannel || config?.settings?.watchdogChannelId || null;
  } catch { /* fall through to env/default */ }
  channelId = channelId || process.env.WATCHDOG_CHANNEL_ID || DEFAULT_WATCHDOG_CHANNEL_ID;
  const channel = await guild.channels.fetch(channelId).catch(() => null)
    || await client.channels.fetch(channelId).catch(() => null);
  if (channel) return channel;
  // Name fallback (same as utils/watchdog.js): a stale/default ID
  // must not silently eat idle-duty flags.
  try {
    const all = await guild.channels.fetch().catch(() => null);
    const coll = all || guild.channels.cache;
    return [...coll.values()].find((c) => c && typeof c.isTextBased === 'function' && c.isTextBased() && /watchdog/i.test(c.name || '')) || null;
  } catch { return null; }
}

async function playerUsername(robloxId) {
  const cached = usernameCache.get(robloxId);
  if (cached && Date.now() - cached.at < USERNAME_CACHE_MS) return cached.username;
  // ER:LC player entries carry "Username:UserId" in Player; the roster
  // tick below already supplies the username, this is only a fallback.
  return cached?.username || null;
}

async function flagIdle(client, guild, { discordId, username, idleMins }) {
  const channel = await resolveWatchdogChannel(client, guild).catch(() => null);
  if (!channel?.isTextBased()) return;
  let mgmtRoleId = null;
  try {
    const config = await getGuildConfig(guild.id);
    const highMod = config?.roles?.highModRoles || [];
    mgmtRoleId = highMod[highMod.length - 1] || null;
  } catch { /* no ping then */ }
  const lines = [
    `## On-duty staff idle in-game\n-# ${mgmtRoleId ? `CC: <@&${mgmtRoleId}> | ` : ''}<@${discordId}>`,
    `<@${discordId}>${username ? ` (**${username}**)` : ''} has been on duty in-game without moving for **${idleMins} minutes**.`,
    '',
    'They may be AFK, stuck, or in a stationary scene - worth a quick check-in from management.',
  ];
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# Roblox: ${username ? `**${username}**` : 'unknown'} · Idle since <t:${Math.floor((Date.now() - idleMins * 60000) / 1000)}:R> · <@${discordId}>`
    ));
  await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { roles: mgmtRoleId ? [mgmtRoleId] : [], users: [discordId], parse: [] },
  }).catch((err) => console.error('[IdleDuty] flag post failed:', err.message));
  console.log(`[IdleDuty] Flagged ${discordId} (${username || 'unknown'}) idle ${idleMins}m on duty.`);
}

async function tick(client) {
  if (running || !client?.user) return;
  const guildId = process.env.GUILD_ID;
  if (!guildId) return;
  running = true;
  try {
    const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
    if (!guild) return;
    const shifts = await Shift.find({ guildId, status: 'active' }).select('discordId').lean().catch(() => []);
    const activeIds = new Set((shifts || []).map((s) => String(s.discordId)));
    for (const id of [...tracked.keys()]) if (!activeIds.has(id)) tracked.delete(id);
    if (!activeIds.size) return;

    const info = await erlc.getServerInfo(guildId, { Players: true }).catch(() => null);
    const players = Array.isArray(info?.Players) ? info.Players : Array.isArray(info?.players) ? info.players : [];
    const byRobloxId = new Map();
    for (const p of players) {
      const x = Number(p?.Location?.LocationX ?? p?.Location?.x ?? p?.Location?.X ?? p?.LocationX ?? p?.X ?? p?.x);
      const z = Number(p?.Location?.LocationZ ?? p?.Location?.z ?? p?.Location?.Z ?? p?.LocationZ ?? p?.Z ?? p?.z);
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      const rawName = String(p?.Player || p?.player || p?.Username || p?.username || '');
      const [uname, uid] = rawName.split(':');
      const robloxId = String(p?.RobloxId ?? p?.robloxId ?? p?.UserId ?? ((uid && /^\d+$/.test(uid)) ? uid : '') ?? '');
      if (!robloxId) continue;
      byRobloxId.set(robloxId, { x, z, username: uname || null });
      if (uname) usernameCache.set(robloxId, { username: uname, at: Date.now() });
    }
    if (!byRobloxId.size) return;

    const now = Date.now();
    for (const discordId of activeIds) {
      const ver = await Verification.findOne({ guildId, discordId }).select('robloxId').lean().catch(() => null);
      const robloxId = String(ver?.robloxId || '');
      if (!robloxId) continue;
      const pos = byRobloxId.get(robloxId);
      if (!pos) { tracked.delete(discordId); continue; }
      const state = tracked.get(discordId);
      if (!state) {
        tracked.set(discordId, { x: pos.x, z: pos.z, lastMovedAt: now, flagged: false, username: pos.username });
        continue;
      }
      const moved = Math.hypot(pos.x - state.x, pos.z - state.z) > MOVE_EPSILON;
      state.x = pos.x; state.z = pos.z;
      if (pos.username) state.username = pos.username;
      if (moved) {
        state.lastMovedAt = now;
        state.flagged = false;
        continue;
      }
      if (!state.flagged && now - state.lastMovedAt >= IDLE_MS) {
        state.flagged = true;
        await flagIdle(client, guild, {
          discordId,
          username: state.username || (await playerUsername(robloxId).catch(() => null)),
          idleMins: Math.round((now - state.lastMovedAt) / 60000),
        }).catch(() => null);
      }
    }
  } catch (err) {
    console.error('[IdleDuty] tick failed:', err.message);
  } finally {
    running = false;
  }
}

function startIdleDuty(client) {
  console.log('[IdleDuty] Idle on-duty detection started (60s poll, 10-minute stillness threshold).');
  setInterval(() => { tick(client).catch(() => null); }, POLL_MS);
}

module.exports = { startIdleDuty, IDLE_MS };
