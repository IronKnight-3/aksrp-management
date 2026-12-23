const GuildConfig = require('../models/GuildConfig');

// This module is the replacement for every hardcoded role/channel ID that
// used to live scattered across command files. Every permission check and
// every log-channel lookup goes through here now - nothing falls back to
// a hardcoded default anymore. If a server hasn't run /config yet, these
// come back empty and the relevant commands/features simply won't work
// until an admin configures them (see denyMissingRole's "no role
// configured" message, and the explicit null-channel guards added at each
// log call site).
//
// Cached in-memory per guild (short TTL) since this gets read on nearly
// every single command invocation and every log send - hitting Mongo that
// often would add real latency to every interaction. Cache is invalidated
// immediately whenever /config actually changes something, so there's
// never a stale-permission window after an admin updates a role.

const CACHE_TTL_MS = 60 * 1000; // 1 minute - short enough that even a missed
                                 // invalidation self-heals fast
const cache = new Map(); // guildId -> { data, fetchedAt }

function emptyConfig(guildId) {
  // No /config command in this build - every server gets these exact
  // fixed defaults (the same role/channel IDs this bot originally shipped
  // hardcoded with), so it works out of the box with zero setup, using
  // your existing .env for anything that used to be an env var (ER:LC key,
  // Dock key/PID). If you ever want per-server customization, use the
  // build that includes the /config command instead.
  return {
    guildId,
    roles: {
      moderationRoles: ['1459609014865236030', '1482023429719724225'],
      highModRoles: ['1482018691439923374', '1482018254158565416', '1482018777347395766', '1482023429719724225', '1482145804440305785'],
      // Originally a "this role or higher" position check rather than a
      // fixed list - simplified to an exact-role list here, which is a
      // more predictable (if slightly less flexible) default.
      erlcStaffRoles: ['1482035269480747250'],
      erlcSeniorStaffRoles: ['1482023429719724225']
    },
    channels: {
      modLog: '1459609025783136395',
      automodLog: process.env.AUTOMOD_LOG_CHANNEL_ID || '1527816487446908968',
      raidLog: process.env.RAID_LOG_CHANNEL_ID || null,
      verificationLog: null, // commands/verification.js has its own hardcoded constant, unaffected by this
      messageLog: '1533031760315809812',
      guildUpdateLog: '1459609026018152492',
      memberUpdateLog: '1459609026018152494',
      inviteLog: '1482021649497981160',
      channelLog: '1459609026018152490',
      roleLog: '1459609026018152491',
      banRequestChannel: '1502006601043673259'
    },
    settings: {
      quarantineRoleId: '1459609014899052715',
      quarantineBypassRoleId: '1459609014886338687',
      banAppealUrl: 'https://appeal.gg/BgPTxgPsPd',
      serverInviteLink: 'https://discord.gg/vgc7EJnZJa',
      erlcApiKey: process.env.ERLC_API_KEY || null,
      dockApiKey: process.env.DOCK_API_KEY || null,
      dockPid: process.env.DOCK_PID || 'PID-pECxvpkG',
      trainingMinPlayers: 30,
      trainingQuizPassScore: 5
    }
  };
}

async function getGuildConfig(guildId) {
  const cached = cache.get(guildId);
  if (cached && (Date.now() - cached.fetchedAt) < CACHE_TTL_MS) {
    return cached.data;
  }

  let doc;
  try {
    doc = await GuildConfig.findOne({ guildId }).lean();
  } catch (err) {
    console.error(`[guildConfig] Failed to fetch config for guild ${guildId}:`, err.message);
    // On a DB hiccup, prefer stale cached data (if any) over a hard empty
    // config that would lock everyone out of every permission-gated
    // command until the DB recovers.
    return cached?.data || emptyConfig(guildId);
  }

  const data = doc || emptyConfig(guildId);
  // Heal configs created before ERLC_API_KEY was set in env: the env
  // seed in emptyConfig only applies at creation, so an existing null
  // key would otherwise stay null forever (watchdog/rank-sync skipping
  // the guild despite a configured env key).
  if (!data.settings?.erlcApiKey) {
    const envKey = String(process.env.ERLC_API_KEY || process.env.ERLC_SERVER_KEY || '').trim();
    if (envKey) {
      data.settings = { ...(data.settings || {}), erlcApiKey: envKey };
      if (doc) GuildConfig.updateOne({ guildId }, { $set: { 'settings.erlcApiKey': envKey } }).catch(() => null);
    }
  }
  // Same heal for the Dock key/PID: the env seed in emptyConfig only
  // applies when the config doc is first created, so a doc created
  // before DOCK_API_KEY was set on the host (or a rotated key) stayed
  // broken forever and every Roblox verification link failed with
  // "No Dock API key configured". Env is the only source in this
  // build (there is no /config command), so heal on any mismatch.
  const envDockKey = String(process.env.DOCK_API_KEY || '').trim();
  if (envDockKey && data.settings?.dockApiKey !== envDockKey) {
    data.settings = { ...(data.settings || {}), dockApiKey: envDockKey };
    if (doc) GuildConfig.updateOne({ guildId }, { $set: { 'settings.dockApiKey': envDockKey } }).catch(() => null);
  }
  const envDockPid = String(process.env.DOCK_PID || '').trim();
  if (envDockPid && data.settings?.dockPid !== envDockPid) {
    data.settings = { ...(data.settings || {}), dockPid: envDockPid };
    if (doc) GuildConfig.updateOne({ guildId }, { $set: { 'settings.dockPid': envDockPid } }).catch(() => null);
  }
  cache.set(guildId, { data, fetchedAt: Date.now() });
  return data;
}

function invalidate(guildId) {
  cache.delete(guildId);
}

/** Convenience: just the role IDs for one tier ('moderationRoles' | 'highModRoles' | 'erlcStaffRoles'). */
async function getRoleTier(guildId, tier) {
  const config = await getGuildConfig(guildId);
  return config.roles?.[tier] || [];
}

/** Convenience: just one channel ID by key (see GuildConfig schema for the full key list). */
async function getChannelId(guildId, key) {
  const config = await getGuildConfig(guildId);
  return config.channels?.[key] || null;
}

/**
 * The core permission check, replacing every scattered
 * `interaction.member.roles.cache.has(HARDCODED_ID) || ownerId` pattern.
 * Returns true if the member holds ANY role in the given tier, or is the
 * guild owner (per the project-wide owner-bypass rule).
 */
async function memberHasTier(member, tier) {
  if (!member) return false;
  if (member.id === member.guild.ownerId) return true;
  const roleIds = await getRoleTier(member.guild.id, tier);
  if (!roleIds.length) return false;
  return roleIds.some(id => member.roles.cache.has(id));
}

async function setRoleTier(guildId, tier, roleIds, updatedBy) {
  const doc = await GuildConfig.findOneAndUpdate(
    { guildId },
    { $set: { [`roles.${tier}`]: roleIds, updatedBy } },
    { upsert: true, new: true }
  );
  invalidate(guildId);
  return doc;
}

async function setChannel(guildId, key, channelId, updatedBy) {
  const doc = await GuildConfig.findOneAndUpdate(
    { guildId },
    { $set: { [`channels.${key}`]: channelId, updatedBy } },
    { upsert: true, new: true }
  );
  invalidate(guildId);
  return doc;
}

/**
 * Returns the effective field values for a template key - configured
 * overrides merged over the hardcoded defaults from utils/templates.js,
 * field by field, so a guild that only customized one field still gets
 * defaults for the rest.
 */
async function getTemplate(guildId, key) {
  const { TEMPLATE_DEFINITIONS } = require('./templates');
  const def = TEMPLATE_DEFINITIONS[key];
  if (!def) return null;

  const config = await getGuildConfig(guildId);
  const overrides = config.templates instanceof Map
    ? Object.fromEntries(config.templates)
    : (config.templates || {});
  const stored = overrides[key] || {};

  const values = {};
  for (const field of def.fields) {
    values[field.key] = (stored[field.key] ?? field.default);
  }
  return values;
}

async function setTemplate(guildId, key, fields, updatedBy) {
  const doc = await GuildConfig.findOneAndUpdate(
    { guildId },
    { $set: { [`templates.${key}`]: fields, updatedBy } },
    { upsert: true, new: true }
  );
  invalidate(guildId);
  return doc;
}

async function setSetting(guildId, key, value, updatedBy) {
  const doc = await GuildConfig.findOneAndUpdate(
    { guildId },
    { $set: { [`settings.${key}`]: value, updatedBy } },
    { upsert: true, new: true }
  );
  invalidate(guildId);
  return doc;
}

module.exports = {
  getGuildConfig, getRoleTier, getChannelId, memberHasTier,
  setRoleTier, setChannel, getTemplate, setTemplate, setSetting, invalidate, emptyConfig
};
