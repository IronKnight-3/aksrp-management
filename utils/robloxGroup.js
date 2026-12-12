const Verification = require('../models/Verification');

const GROUP_ID = '1060588120';
const API_KEY = process.env.ROBLOX_API_KEY;
const STAFF_DISCORD_ROLE_ID = '1459609014852784441'; // The role required to auto-join
const STAFF_ROBLOX_ROLE_ID = '774536015'; // Staff Team Roblox Rank ID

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
    const memberUrl = `https://apis.roblox.com/cloud/v2/groups/${GROUP_ID}/memberships?filter=user=='users/${robloxId}'`;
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
    const updateUrl = `https://apis.roblox.com/cloud/v2/${membershipPath}`;
    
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
 * Background loop to auto-accept join requests for verified staff members.
 */
async function processJoinRequests(client) {
  if (!API_KEY) return;
  const guild = client.guilds.cache.first();
  if (!guild) return;

  try {
    // 1. Fetch pending join requests from Roblox
    const reqUrl = `https://apis.roblox.com/cloud/v2/groups/${GROUP_ID}/join-requests`;
    const res = await fetch(reqUrl, { headers: { 'x-api-key': API_KEY } });
    
    if (!res.ok) return;
    const data = await res.json();
    const requests = data.groupJoinRequests || [];

    if (requests.length === 0) return;

    for (const request of requests) {
      const userPath = request.user; // "users/123456789"
      const robloxId = userPath.split('/')[1];
      const joinRequestId = request.path.split('/').pop(); // "join-requests/987654"

      // 2. Check if this Roblox user is linked to a Discord user
      const verifyData = await Verification.findOne({ robloxId }).catch(() => null);
      if (!verifyData) continue; // Not verified, skip

      // 3. Check if they have the required Discord role
      const member = await guild.members.fetch(verifyData.discordId).catch(() => null);
      if (!member || !member.roles.cache.has(STAFF_DISCORD_ROLE_ID)) continue;

      // 4. Accept the join request
      const acceptUrl = `https://apis.roblox.com/cloud/v2/groups/${GROUP_ID}/${request.path}:accept`;
      const acceptRes = await fetch(acceptUrl, {
        method: 'POST',
        headers: { 'x-api-key': API_KEY }
      });

      if (acceptRes.ok) {
        console.log(`[Roblox Group] Auto-accepted join request for ${member.user.tag} (${robloxId})`);
        
        // 5. Wait a second for Roblox to process, then promote them to Staff Team
        setTimeout(async () => {
          await syncRank(verifyData.discordId, STAFF_DISCORD_ROLE_ID, 'promote').catch(() => null);
        }, 3000);
        
        // DM the user
        member.send('<a:checkmark:1482036290022015014> **Roblox Group Joined**\nYour request to join the Arkansas State Roleplay Roblox Group has been automatically accepted, and you have been ranked up to Staff Team!').catch(() => null);
      }
    }
  } catch (e) {
    console.error('[Roblox Group] Join Request Poller Error:', e);
  }
}

function startGroupJoinPoller(client) {
  console.log('[Roblox Group] Join request poller started.');
  setInterval(() => processJoinRequests(client), 2 * 60 * 1000); // Check every 2 minutes
}

module.exports = { syncRank, startGroupJoinPoller, ROLE_MAPPING, GROUP_ID };