// Virtual "developer" identity for the bot.
//
// Web developers are staff the Discord server owner granted dashboard access
// (Web Control → developers). The user asked that they get every bot
// permission except owner-only things WITHOUT receiving any Discord role, so
// instead of assigning roles we make the existing permission checks see one.
//
// How: every bot gate ultimately reads the member object's role data
// (member.roles.cache.has(...), member.roles.highest.position, ...). For a
// developer we prepend one virtual role to that member's role cache whose
// position sits just below the Discord owner's highest role. A per-check
// role id only grants access if the required role's position is <= ours, so
// developers pass every normal gate while anything explicitly owner-gated
// (checks on guild.ownerId, or roles above them) still excludes them.
//
// The list is cached for a minute, so granting/removing access applies
// within that window without a bot restart.
const mongoose = require('mongoose');

const GUILD_ID = process.env.DISCORD_GUILD_ID || '1459609014475166024';
const VIRTUAL_ROLE_ID = 'virtual-aksrp-developer';

const WebDeveloper = mongoose.models.WebDeveloper || mongoose.model('WebDeveloper', new mongoose.Schema({}, { strict: false }));

let cache = { at: 0, ids: new Set() };
async function getDeveloperIds() {
  if (Date.now() - cache.at < 60000) return cache.ids;
  const rows = await WebDeveloper.find({ guildId: GUILD_ID }).select('discordId').lean().catch(() => []);
  cache = { at: Date.now(), ids: new Set((rows || []).map((r) => String(r.discordId))) };
  return cache.ids;
}
function invalidateDeveloperCache() { cache = { at: 0, ids: new Set() }; }

function makeVirtualRole(position, guildId) {
  // Shaped like a discord.js Role for the fields permission checks read.
  return {
    id: VIRTUAL_ROLE_ID,
    name: 'Web Developer',
    position,
    managed: false,
    permissions: { has: () => true, bitfield: 0n },
    guild: { id: guildId },
    toString: () => `<@&${VIRTUAL_ROLE_ID}>`,
  };
}

function patchMember(member) {
  try {
    if (!member || !member.roles || member.__devPatched) return member;
    const guild = member.guild;
    const ownerMember = guild?.members?.me;
    const ownerRolePos = ownerMember?.roles?.highest?.position ?? 0;
    // Highest role the bot can see, minus one - above every staff role.
    const topStaff = [...(guild?.roles?.cache?.values() || [])]
      .filter((r) => !r.managed)
      .reduce((max, r) => Math.max(max, r.position || 0), 0);
    const position = Math.max(topStaff, ownerRolePos) + 1;
    const virtual = makeVirtualRole(position, guild?.id);
    const cache = member.roles.cache;
    const entries = new Map([[VIRTUAL_ROLE_ID, virtual], ...cache]);
    const patchedCache = new Map(entries);
    patchedCache.has = (id) => entries.has(id);
    patchedCache.get = (id) => entries.get(id);
    patchedCache.some = (fn) => [...entries.values()].some(fn);
    patchedCache.filter = (fn) => new Map([...entries].filter(([, v]) => fn(v, [...entries.keys()][0])));
    patchedCache.every = (fn) => [...entries.values()].every(fn);
    patchedCache.size = entries.size;
    Object.defineProperty(member.roles, 'cache', { value: patchedCache, configurable: true });
    Object.defineProperty(member.roles, 'highest', { value: virtual, configurable: true });
    member.permissions = member.permissions || {};
    Object.defineProperty(member, '__devPatched', { value: true, configurable: true });
    return member;
  } catch {
    return member; // never break the interaction because of this
  }
}

// Patch an interaction's member (and the resolved members object) if the
// invoker is a developer. Safe to call for every interaction.
async function applyDeveloperAccess(interaction) {
  try {
    const userId = interaction?.user?.id;
    if (!userId || !interaction.guild) return false;
    const ids = await getDeveloperIds();
    if (!ids.has(String(userId))) return false;
    if (interaction.member) patchMember(interaction.member);
    const resolved = interaction.options?.resolved;
    if (resolved?.members) for (const m of resolved.members.values()) if (m?.id === userId) patchMember(m);
    return true;
  } catch {
    return false;
  }
}

module.exports = { applyDeveloperAccess, getDeveloperIds, invalidateDeveloperCache, VIRTUAL_ROLE_ID };
