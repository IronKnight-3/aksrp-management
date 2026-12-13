const Verification = require('../models/Verification');

const GROUP_ID = '1060588120';
const API_KEY = process.env.ROBLOX_API_KEY;
const TRAINEE_ROLE_ID = '1459609014852784441'; // Trainee (entry staff)
const STAFF_TEAM_ROLE_ID = '1459609014865236034'; // Staff Team
// Discord roles that count as "part of the staff team" for auto-accept.
// (Previously the gate was the Trainee role alone, so anyone promoted
// past Trainee — role removed — was silently skipped forever.)
const STAFF_GATE_ROLE_IDS = [
  TRAINEE_ROLE_ID,
  STAFF_TEAM_ROLE_ID,
  '1482035269480747250', // SHR Team (management)
  '1459609014823424075', // Department Administration
];
// Which Discord role drives the post-accept Roblox rank, highest first.
// Trainees take the Staff Team entry rank (handled in the poller).
const STAFF_RANK_PRIORITY = [
  '1459609014823424075', // Department Administration
  '1482035269480747250', // SHR Team
  STAFF_TEAM_ROLE_ID,
  TRAINEE_ROLE_ID,
];

// Map Discord Role IDs to Roblox Group Role IDs
const ROLE_MAPPING = {
  '1459609014865236034': '774536015', // Staff Team
  '1482035269480747250': '774492009', // SHR Team
  '1459609014823424075': '773527589'  // Department Administration
};

/**
 * Updates a user's Roblox Group Rank based on their Discord Role.
 */
async function syncRank(discordId, discordRoleId, action = 'promote') {
  if (!API_KEY) return { ok: false, error: 'Roblox API Key is not set.' };
  
  const newRobloxRoleId = ROLE_MAPPING[discordRoleId];
  if (!newRobloxRoleId) {
    return { ok: false, error: 'That Discord role is not mapped to a Roblox group rank.' };
  }

  const verifyData = await Verification.findOne({ discordId }).catch(() => null);
  if (!verifyData || !verifyData.robloxId) {
    return { ok: false, error: 'User is not verified / linked to a Roblox account.' };
  }

  const robloxId = verifyData.robloxId;

  try {
    // CEL filter syntax: user == 'users/<id>' (single quotes — the
    // old double-quoted form is a parse error and every rank sync
    // failed at the Fetch Member step).
    const memberUrl = `https://apis.roblox.com/cloud/v2/groups/${GROUP_ID}/memberships?filter=${encodeURIComponent(`user == 'users/${robloxId}'`)}`;
    const memberRes = await fetch(memberUrl, { headers: { 'x-api-key': API_KEY } });

    if (!memberRes.ok) {
      const err = await memberRes.text();
      return { ok: false, error: `Roblox API Error (Fetch Member): ${err}` };
    }

    const memberData = await memberRes.json();
    if (!memberData.groupMemberships || memberData.groupMemberships.length === 0) {
      return { ok: false, error: 'User is not in the Roblox Group. They must join the group first.' };
    }

    const membershipPath = memberData.groupMemberships[0].path; 
    const updateUrl = `https://apis.roblox.com/cloud/v2/${membershipPath}?updateMask=role`;
    
    const updateRes = await fetch(updateUrl, {
      method: 'PATCH',
      headers: { 
        'x-api-key': API_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        role: `groups/${GROUP_ID}/roles/${newRobloxRoleId}`
      })
    });

    if (!updateRes.ok) {
      const err = await updateRes.text();
      return { ok: false, error: `Roblox API Error (Update Rank): ${err}` };
    }

    return { ok: true, robloxId, newRoleId: newRobloxRoleId };

  } catch (e) {
    console.error('[Roblox Group Sync] Error:', e);
    return { ok: false, error: e.message };
  }
}

/**
 * Background loop to auto-accept join requests for verified staff
 * members (any staff-team Discord role: Trainee, Staff Team, SHR Team
 * or Department Administration). Non-staff requests are left pending
 * for manual review. Failures are logged with the real HTTP status so
 * a bad/mis-scoped ROBLOX_API_KEY is visible instead of silent.
 */
let polling = false;
async function processJoinRequests(client) {
  if (!API_KEY || polling) return;
  polling = true;
  try {
    const guild = (process.env.GUILD_ID && client.guilds.cache.get(process.env.GUILD_ID)) || client.guilds.cache.first();
    if (!guild) return;

    // 1. Fetch pending join requests from Roblox. Paginated on purpose:
    // non-staff requests stay pending forever, so without following the
    // token a staff request sitting behind them would never be seen.
    const requests = [];
    let pageToken = '';
    for (let page = 0; page < 10; page++) {
      const reqUrl = `https://apis.roblox.com/cloud/v2/groups/${GROUP_ID}/join-requests?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const res = await fetch(reqUrl, { headers: { 'x-api-key': API_KEY } });
      if (!res.ok) {
        if (page === 0) console.error(`[Roblox Group] Could not list join requests (HTTP ${res.status}): ${(await res.text().catch(() => '')).slice(0, 300)} — check ROBLOX_API_KEY has Groups access for group ${GROUP_ID}.`);
        break;
      }
      const data = await res.json().catch(() => ({}));
      for (const r of (data.groupJoinRequests || [])) requests.push(r);
      pageToken = data.nextPageToken || '';
      if (!pageToken) break;
    }
    if (requests.length === 0) return;

    for (const request of requests) {
      const userPath = String(request.user || ''); // "users/123456789"
      const robloxId = userPath.split('/')[1] || '';
      if (!robloxId) continue;

      // 2. Linked to a Discord account?
      const verifyData = await Verification.findOne({ robloxId }).catch(() => null);
      if (!verifyData) continue; // Not verified, skip

      // 3. Part of the staff team? (Trainee / Staff Team / SHR / Dept Admin)
      const member = guild.members.cache.get(verifyData.discordId) || await guild.members.fetch(verifyData.discordId).catch(() => null);
      if (!member) continue;
      const heldGateRole = STAFF_GATE_ROLE_IDS.find((r) => member.roles.cache.has(r));
      if (!heldGateRole) continue;

      // 4. Accept the join request. request.path is the full resource
      // name ("groups/<id>/join-requests/<id>") — strip the leading
      // groups/<id>/ so the URL is correct however the shape comes back.
      // (The old code kept it, doubling the prefix → every accept 404'd
      // silently.)
      const cleanPath = String(request.path || '').replace(/^groups\/\d+\//, '');
      const acceptUrl = `https://apis.roblox.com/cloud/v2/groups/${GROUP_ID}/${cleanPath}:accept`;
      const acceptRes = await fetch(acceptUrl, {
        method: 'POST',
        headers: { 'x-api-key': API_KEY }
      });

      if (!acceptRes.ok) {
        console.error(`[Roblox Group] Accept failed for ${member.user.tag} (${robloxId}) — HTTP ${acceptRes.status}: ${(await acceptRes.text().catch(() => '')).slice(0, 300)}`);
        continue;
      }
      console.log(`[Roblox Group] Auto-accepted join request for ${member.user.tag} (${robloxId}) — staff role ${heldGateRole}.`);

      // 5. Rank them to match their highest staff-team Discord role
      // (Trainee → Staff Team entry rank). Result is logged, not swallowed.
      const heldRankRole = STAFF_RANK_PRIORITY.find((r) => member.roles.cache.has(r)) || heldGateRole;
      const rankRoleId = heldRankRole === TRAINEE_ROLE_ID ? STAFF_TEAM_ROLE_ID : heldRankRole;
      setTimeout(async () => {
        const rankResult = await syncRank(verifyData.discordId, rankRoleId, 'promote').catch((e) => ({ ok: false, error: e.message }));
        if (rankResult?.ok) console.log(`[Roblox Group] Ranked ${member.user.tag} (${robloxId}) to Roblox role ${rankResult.newRoleId} after auto-accept.`);
        else console.error(`[Roblox Group] Post-accept rank sync failed for ${member.user.tag} (${robloxId}): ${rankResult?.error || 'unknown error'}`);
      }, 3000);

      // DM the user
      member.send(`<a:checkmark:1482036290022015014> **Roblox Group Joined**\nYour request to join the Arkansas State Roleplay Roblox Group has been automatically accepted${ROLE_MAPPING[rankRoleId] ? ', and ranked to match your staff team role' : ''}!`).catch(() => null);
    }
  } catch (e) {
    console.error('[Roblox Group] Join Request Poller Error:', e);
  } finally {
    polling = false;
  }
}

function startGroupJoinPoller(client) {
  if (!API_KEY) {
    console.warn(`[Roblox Group] ROBLOX_API_KEY is not set on the bot host — staff join-request auto-accept is DISABLED. Set a Roblox Open Cloud API key with Groups access for group ${GROUP_ID} in the bot env.`);
    return;
  }
  console.log('[Roblox Group] Join request poller started (every 2 min) — auto-accepting verified staff-team members.');
  setTimeout(() => processJoinRequests(client).catch(() => null), 15000);
  setInterval(() => processJoinRequests(client).catch(() => null), 2 * 60 * 1000); // Check every 2 minutes
}

module.exports = { syncRank, startGroupJoinPoller, ROLE_MAPPING, GROUP_ID };