// Virtual "developer" identity for the bot.
//
// Web developers are staff the Discord server owner granted dashboard access
// (Web Control → developers). The user asked that they get bot permissions
// WITHOUT receiving any Discord role, and that a developer rank's ticked
// permissions decide what they may do:
//
//   - no rank  -> every bot permission (owner-equivalent, like full access)
//   - rank     -> only the bot permissions its keys map to (BOT_PERMISSION_MAP)
//
// How: every bot gate ultimately reads the member object's role data
// (member.roles.cache.has(...), member.roles.highest.position, ...). For a
// developer we prepend one virtual role to that member's role cache whose
// position sits just below the Discord owner's highest role, so they pass
// every normal gate; anything explicitly owner-gated (checks on
// guild.ownerId) still excludes them.
//
// The list is cached for a minute, so granting/removing access applies
// within that window without a bot restart.
const mongoose = require('mongoose');

const GUILD_ID = process.env.DISCORD_GUILD_ID || '1459609014475166024';
const VIRTUAL_ROLE_ID = 'virtual-aksrp-developer';

const WebDeveloper = mongoose.models.WebDeveloper || mongoose.model('WebDeveloper', new mongoose.Schema({}, { strict: false }));
const DeveloperRank = mongoose.models.DeveloperRank || mongoose.model('DeveloperRank', new mongoose.Schema({}, { strict: false }));

// Bot areas a dashboard permission can unlock. Keys must match the
// `permissions` array of DeveloperRank documents.
const BOT_PERMISSION_MAP = {
  'section:staff': ['commands', 'moderation'],
  'section:highranks': ['commands', 'moderation', 'applications'],
  'section:management': ['commands', 'moderation'],
  'section:discord-staff': ['commands', 'moderation'],
  'section:administration': ['commands', 'settings'],
  'section:trainings': ['commands', 'trainings'],
  'section:giveaways': ['commands', 'giveaways'],
  'section:appeals': ['commands', 'appeals'],
  'action:botcontrol': ['botcontrol'],
  'action:settings': ['settings'],
  'action:infractions': ['moderation'],
  'action:promotions': ['moderation'],
  'action:loa': ['moderation'],
  'action:applications': ['applications'],
  'action:marketplace': ['marketplace'],
  'action:giveaways': ['giveaways'],
  'action:discord': ['discord'],
  'action:blacklist': ['moderation'],
};

let cache = { at: 0, users: new Map() };
async function loadUsers() {
  if (Date.now() - cache.at < 60000 && cache.users.size) return cache.users;
  const [devs, ranks] = await Promise.all([
    WebDeveloper.find({ guildId: GUILD_ID }).select('discordId rankId').lean().catch(() => []),
    DeveloperRank.find({ guildId: GUILD_ID }).lean().catch(() => []),
  ]);
  const byId = new Map((ranks || []).map((r) => [String(r._id), r]));
  const users = new Map();
  for (const d of devs || []) {
    const rank = d.rankId ? byId.get(String(d.rankId)) : null;
    // No rank record -> full access. A rank -> exactly its permissions.
    const perms = rank ? (rank.permissions || []) : ['*'];
    users.set(String(d.discordId), { rankName: rank?.name || null, permissions: perms });
  }
  cache = { at: Date.now(), users };
  return users;
}
async function getDeveloperIds() { return new Set((await loadUsers()).keys()); }
function invalidateDeveloperCache() { cache = { at: 0, users: new Map() }; }

// Does this developer's rank allow a given bot area? Both the explicit
// bot:<area> keys and the older section/action keys are honoured, so ranks
// created before the Bot group existed keep working.
async function developerCan(userId, area) {
  const u = (await loadUsers()).get(String(userId));
  if (!u) return false;
  if (u.permissions.includes('*')) return true;
  return u.permissions.some((key) => key === `bot:${area}` || (BOT_PERMISSION_MAP[key] || []).includes(area));
}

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
    // Above every staff role so normal gates pass.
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
    const users = await loadUsers();
    if (!users.has(String(userId))) return false;
    if (interaction.member) patchMember(interaction.member);
    const resolved = interaction.options?.resolved;
    if (resolved?.members) for (const m of resolved.members.values()) if (m?.id === userId) patchMember(m);
    return true;
  } catch {
    return false;
  }
}

module.exports = { applyDeveloperAccess, getDeveloperIds, developerCan, invalidateDeveloperCache, VIRTUAL_ROLE_ID, BOT_PERMISSION_MAP };
