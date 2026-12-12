// WDCRP staff rank structure — single source of truth for /promote.
//
// RANKS is ordered highest -> lowest exactly as specced. `index` is that
// position and is what every hierarchy comparison in this file (and in
// commands/promote.js) is based on. We deliberately do NOT use Discord's
// live role.position for this (the way a few older commands like nick.js /
// role.js do for their own simpler "role or higher" checks) — this ladder
// has specific branching promotion rules (teams, the High Rank badge, the
// cooldown cutoff) that only make sense against this explicit list, and it
// keeps working correctly even if someone drags roles around in Server
// Settings and breaks their Discord position order.
//
// A lower `index` = a more senior rank.

const TEAM_TAGS = {
  ownership: '1482023429719724225',       // Ownership/Directive Team
  management: '1482035269480747250',      // Management Team
  internal_affairs: '1482033864108150935', // Internal Affairs Team
  administration: '1482029595703378031',  // Administration Team
  moderation: '1459609014475166025'       // Moderation Team
};

// High Rank Role — not a promotable rank on its own. It's a badge kept on
// everyone whose rank is Trial Internal Affairs or higher (i.e. anything
// above the Administration Team). Managed automatically by promote.js.
const HIGH_RANK_ROLE_ID = '1482033963781325002';

// Only the physical Discord server owner may promote someone into this rank.
const OWNERS_ROLE_ID = '1482145804440305785';

// The entry point new/roleless staff enter the automatic-promotion system
// at (see getAutoPromotionTarget below) — there's no "Trainee" rank in the
// managed ladder, so anyone holding none of these roles at all starts here.
const MODERATION_ENTRY_ROLE_ID = '1482028541037252692'; // Junior Moderator

const RANKS = [
  { id: '1482145804440305785', name: 'Owners',                  team: 'ownership' },
  { id: '1482023429719724225', name: 'Ownership/Directive Team', team: 'ownership' },
  { id: '1459609014886338682', name: 'Director',                team: 'ownership' },
  { id: '1459609014873620799', name: 'Deputy Director',         team: 'ownership' },
  { id: '1459609014873620800', name: 'Assistant Director',      team: 'ownership' },

  { id: '1482035269480747250', name: 'Management Team',         team: 'management' },
  { id: '1482128498716966972', name: 'Community Management',    team: 'management' },
  { id: '1482128426579132536', name: 'Senior Management',       team: 'management' },
  { id: '1482128358811631656', name: 'Management',              team: 'management' },
  { id: '1482128299479142492', name: 'Junior Management',       team: 'management' },
  { id: '1482128227760869397', name: 'Trial Management',        team: 'management' },

  { id: '1482033864108150935', name: 'Internal Affairs Team',   team: 'internal_affairs' },
  { id: '1482127770359169045', name: 'Senior Internal Affairs', team: 'internal_affairs' },
  { id: '1482127446110109788', name: 'Internal Affairs',        team: 'internal_affairs' },
  { id: '1482045796483469444', name: 'Junior Internal Affairs', team: 'internal_affairs' },
  { id: '1482127069281521815', name: 'Trial Internal Affairs',  team: 'internal_affairs' },

  { id: '1482029595703378031', name: 'Administration Team',     team: 'administration' },
  { id: '1482030104774184990', name: 'Head Administrator',      team: 'administration' },
  { id: '1482030032187818126', name: 'Senior Administrator',    team: 'administration' },
  { id: '1482029919318970570', name: 'Administrator',           team: 'administration' },
  { id: '1482029777165619401', name: 'Junior Administrator',    team: 'administration' },

  { id: '1459609014475166025', name: 'Moderation Team',         team: 'moderation' },
  { id: '1482029423518552095', name: 'Head Moderator',          team: 'moderation' },
  { id: '1482029280077676595', name: 'Senior Moderator',        team: 'moderation' },
  { id: '1482028849582706769', name: 'Moderator',               team: 'moderation' },
  { id: '1482028541037252692', name: 'Junior Moderator',        team: 'moderation' }
].map((rank, index) => ({ ...rank, index }));

// The cutoff for the cooldown rule / the High Rank badge: "above the
// Administration Team" means Trial Internal Affairs (last IA rank) and
// everything more senior than it.
const HIGH_RANK_THRESHOLD_INDEX = RANKS.find(r => r.name === 'Trial Internal Affairs').index;

// Minimum rank required to run /promote at all: the Management Team role,
// or anything more senior (per spec: "locked behind the Management Team
// role or any higher role").
const PROMOTE_COMMAND_GATE_INDEX = RANKS.find(r => r.id === TEAM_TAGS.management).index;

// Only Ownership/Directive Team (or higher) can push a promotion through
// the 7-day cooldown warning.
const COOLDOWN_OVERRIDE_INDEX = RANKS.find(r => r.id === TEAM_TAGS.ownership).index;

// Every role ID this system manages (team tags + individual ranks),
// excluding the High Rank badge — that one is explicitly exempt from the
// "strip old team roles" step on a cross-team promotion.
const ALL_MANAGED_ROLE_IDS = RANKS.map(r => r.id);

const RANKS_BY_ID = new Map(RANKS.map(r => [r.id, r]));

function getRank(roleId) {
  return RANKS_BY_ID.get(roleId) || null;
}

const TAG_ROLE_IDS = new Set(Object.values(TEAM_TAGS));

// The ceiling for the automatic shift-quota promotion system: it can carry
// someone up through Moderation -> Administration -> Internal Affairs ->
// Management, but never automatically hands out an Ownership/Directive
// Team rank (Assistant Director and up) — reaching Community Management
// (the top of the Management ladder) is as far as it goes on its own.
// Anything past that is always a deliberate, handpicked /promote.
const AUTO_PROMOTABLE_TEAMS = new Set(['moderation', 'administration', 'internal_affairs', 'management']);

/**
 * The most senior role a member holds AT ALL, team tags included. A team
 * tag sits one step more senior than every specific rank under it (e.g.
 * Management Team is more senior than Community Management), so this is
 * the right metric for "what's the highest privilege level this person
 * effectively holds" — used for the /promote command gate (Management
 * Team role or higher) and for capping what a promoter is allowed to hand
 * out (nothing above their own level).
 *
 * NOT the right metric for "what is this person's specific title" — for
 * that (comparing a target's current rank, walking the automatic-promotion
 * ladder, labeling "Old Rank" in the announcement), use getMemberRank
 * instead. A regular team member holds both their team's tag AND their
 * specific rank simultaneously, and for those purposes the specific rank
 * is what matters, not the tag that happens to sit above it.
 */
function getMemberSeniority(member) {
  let best = null;
  for (const roleId of member.roles.cache.keys()) {
    const rank = RANKS_BY_ID.get(roleId);
    if (rank && (!best || rank.index < best.index)) best = rank;
  }
  return best;
}

/**
 * A member's specific current title — the most senior NON-tag rank they
 * hold, e.g. "Community Management" rather than the "Management Team" tag
 * that's also assigned to them. Falls back to the most senior tag only if
 * they hold no specific rank at all (a rare/manual edge case — a bare team
 * tag with no titled rank underneath it).
 *
 * This — not getMemberSeniority — is what /promote's "already holds this
 * rank or higher" check and the automatic-promotion ladder walk are based
 * on; using the tag-inclusive version there would make every promotion
 * inside a team look like it's targeting "the team tag's rank or below",
 * which breaks the ladder (see utils/autoPromotion.js).
 */
function getMemberRank(member) {
  let bestTitle = null;
  let bestTag = null;
  for (const roleId of member.roles.cache.keys()) {
    const rank = RANKS_BY_ID.get(roleId);
    if (!rank) continue;
    if (TAG_ROLE_IDS.has(rank.id)) {
      if (!bestTag || rank.index < bestTag.index) bestTag = rank;
    } else if (!bestTitle || rank.index < bestTitle.index) {
      bestTitle = rank;
    }
  }
  return bestTitle || bestTag;
}

/** Every managed role ID (rank or team tag) this member currently holds. */
function getMemberManagedRoleIds(member) {
  return member.roles.cache.filter(role => RANKS_BY_ID.has(role.id) || role.id === HIGH_RANK_ROLE_ID)
    .map(role => role.id);
}

/**
 * Case-insensitive substring search over rank names, for the /promote
 * `rank` option's autocomplete (there are 26 promotable ranks, past
 * Discord's 25-choice limit for a plain string option, so this is
 * autocomplete-driven instead of a fixed choices list).
 */
function searchRanks(query) {
  const q = (query || '').toLowerCase();
  // Team tags (Management Team, Administration Team, etc.) aren't
  // selectable promotion targets — they're assigned/removed automatically
  // alongside a person's specific rank (see computeFinalRoleIds), never
  // chosen directly.
  return RANKS.filter(r => !TAG_ROLE_IDS.has(r.id) && r.name.toLowerCase().includes(q)).slice(0, 25);
}

/**
 * The single-step "next rank" used by the automatic shift-quota promotion
 * system (see utils/autoPromotion.js).
 *
 *  - Someone holding none of these managed roles at all enters at the
 *    bottom of the Moderation Team ladder (Junior Moderator) — that's the
 *    designated entry team for new staff (there's no separate "Trainee"
 *    rank in this ladder).
 *  - Within a team's own ladder (e.g. Junior Moderator -> Moderator ->
 *    Senior Moderator -> Head Moderator), the next rank up is returned.
 *  - Reaching the TOP of a ladder (Head Moderator, Head Administrator,
 *    Senior Internal Affairs) automatically crosses into the entry-level
 *    rank of the next team up (e.g. Head Moderator -> Junior
 *    Administrator, Head Administrator -> Trial Internal Affairs) — the
 *    bare team-tag roles in between are skipped over since they aren't
 *    real promotable titles on their own.
 *  - Management is the CEILING for automatic promotion: it can carry
 *    someone all the way up to Community Management (the top of the
 *    Management ladder), but never automatically hands out an
 *    Ownership/Directive Team rank (Assistant Director and up, including
 *    Owners). Once someone's at the top of Management, every further step
 *    is a deliberate, handpicked /promote.
 *
 * Returns null when there's no automatic next step.
 */
function getAutoPromotionTarget(currentRank) {
  if (!currentRank) {
    return RANKS_BY_ID.get(MODERATION_ENTRY_ROLE_ID);
  }

  for (let i = currentRank.index - 1; i >= 0; i--) {
    const candidate = RANKS[i];
    if (candidate.id === OWNERS_ROLE_ID) return null; // never automatic — ladder ends here
    if (TAG_ROLE_IDS.has(candidate.id)) continue; // bare team tags aren't a promotion target
    if (!AUTO_PROMOTABLE_TEAMS.has(candidate.team)) return null; // Ownership/Directive Team+ is handpicked only
    return candidate;
  }
  return null;
}

/**
 * The full set of role IDs a member should hold after being moved to
 * `newRank`: every currently-held managed role (team tags + ranks) is
 * dropped EXCEPT the High Rank badge (the one explicit exception to
 * "strip old team roles on promotion"), then the new rank's own team tag
 * (if any) and the High Rank badge (if the new rank qualifies) are added.
 * Shared by the manual /promote command and the automatic quota-based
 * system so both apply identical role logic.
 */
function computeFinalRoleIds(member, newRank) {
  const newTeamTagId = newRank.team ? TEAM_TAGS[newRank.team] : null;
  const idsToAdd = new Set([newRank.id]);
  if (newTeamTagId && newTeamTagId !== newRank.id) idsToAdd.add(newTeamTagId);
  if (newRank.index <= HIGH_RANK_THRESHOLD_INDEX) idsToAdd.add(HIGH_RANK_ROLE_ID);

  const currentManagedIds = getMemberManagedRoleIds(member);
  const finalRoleIds = new Set(member.roles.cache.keys());
  for (const id of currentManagedIds) {
    if (id !== HIGH_RANK_ROLE_ID) finalRoleIds.delete(id);
  }
  for (const id of idsToAdd) finalRoleIds.add(id);

  return { finalRoleIds, idsToAdd };
}

function isTeamTag(roleId) {
  return TAG_ROLE_IDS.has(roleId);
}

// Only members holding this role are eligible to be promoted at all via
// /promote — the same "staff" role /shift and the ER:LC rank sync gate on
// (utils/shifts.js's SHIFT_ELIGIBLE_ROLE_ID). Someone without it isn't
// considered active/onboarded staff yet, regardless of what rank roles
// they might otherwise hold.
const PROMOTABLE_STAFF_ROLE_ID = '1459609014865236034';

/**
 * The role set a member should hold after VOIDING a promotion — i.e.
 * reverting back to whatever their rank was before it. Deliberately
 * different from computeFinalRoleIds: a promotion always keeps the High
 * Rank badge once earned (per spec), but voiding one has to be able to
 * take it back — if oldRank no longer qualifies for it, it comes off. So
 * this strips every managed role unconditionally (including High Rank)
 * and only re-adds what oldRank itself calls for.
 *
 * @param {import('discord.js').GuildMember} member
 * @param {object|null} oldRank - a RANKS entry, or null if they held no
 *   managed rank before the promotion being voided (reverts to "no rank").
 */
function computeRevertedRoleIds(member, oldRank) {
  const currentManagedIds = getMemberManagedRoleIds(member); // tags + ranks + High Rank
  const finalRoleIds = new Set(member.roles.cache.keys());
  for (const id of currentManagedIds) finalRoleIds.delete(id);

  if (oldRank) {
    const oldTeamTagId = oldRank.team ? TEAM_TAGS[oldRank.team] : null;
    finalRoleIds.add(oldRank.id);
    if (oldTeamTagId && oldTeamTagId !== oldRank.id) finalRoleIds.add(oldTeamTagId);
    if (oldRank.index <= HIGH_RANK_THRESHOLD_INDEX) finalRoleIds.add(HIGH_RANK_ROLE_ID);
  }

  return finalRoleIds;
}

/**
 * Whether a member is allowed to run /promote and /promotion at all:
 * the Management Team role, anything more senior than it, or the guild
 * owner. Shared by both commands so their access requirement can never
 * quietly drift apart from one another.
 */
function hasPromoteAccess(member, isGuildOwner) {
  if (isGuildOwner) return true;
  const seniority = getMemberSeniority(member);
  return !!seniority && seniority.index <= PROMOTE_COMMAND_GATE_INDEX;
}

module.exports = {
  RANKS,
  RANKS_BY_ID,
  TEAM_TAGS,
  HIGH_RANK_ROLE_ID,
  OWNERS_ROLE_ID,
  MODERATION_ENTRY_ROLE_ID,
  PROMOTABLE_STAFF_ROLE_ID,
  HIGH_RANK_THRESHOLD_INDEX,
  PROMOTE_COMMAND_GATE_INDEX,
  COOLDOWN_OVERRIDE_INDEX,
  ALL_MANAGED_ROLE_IDS,
  getRank,
  getMemberRank,
  getMemberSeniority,
  getMemberManagedRoleIds,
  searchRanks,
  getAutoPromotionTarget,
  computeFinalRoleIds,
  computeRevertedRoleIds,
  hasPromoteAccess,
  isTeamTag
};
