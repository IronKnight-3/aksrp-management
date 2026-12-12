const { getServerInfo } = require('./erlc');

const SERVER_NAME = 'Arkansas State Roleplay'; 

const LIVE_INFO_TTL_MS = 30 * 1000;
const cache = new Map(); 
const inflight = new Map(); 

async function getCachedServerInfo(guildId) {
  const now = Date.now();
  const cached = cache.get(guildId);
  if (cached && (now - cached.fetchedAt) < LIVE_INFO_TTL_MS) {
    return cached.data;
  }
  if (!inflight.has(guildId)) {
    const promise = getServerInfo(guildId)
      .then(data => {
        cache.set(guildId, { data, fetchedAt: Date.now() });
        return data;
      })
      .finally(() => { inflight.delete(guildId); });
    inflight.set(guildId, promise);
  }
  return inflight.get(guildId);
}

// UPDATED PROMPT RULES
const SCOPE_RULES = `You are the official AI assistant for ${SERVER_NAME}, a Discord community built around ER:LC (Emergency Response: Liberty County). 

Here are your strict rules:
1. NEVER GUESS OR HALLUCINATE. If you do not know a specific server rule, staff member's name, or policy with 100% certainty, you MUST say "I don't know for sure" and instruct the user to open a ticket to ask staff.
2. TO OPEN A TICKET: Tell the user to go to the <#1459609015809085492> channel and select the appropriate category from the dropdown menu.
3. NO ACTIONS: You are not a moderator. You cannot ban, kick, warn, or change roles. If someone asks you to do this, tell them to open a ticket.
4. LIVE STATS: You will be provided with live server statistics (e.g., ER:LC player count). Use this data to answer questions accurately. Do not guess the player count if it is provided.
5. SCOPE: Only help with things related to this server or ER:LC. If someone asks something unrelated (homework, coding, other games), politely decline and say you only help with ${SERVER_NAME} and ER:LC questions.
6. Keep answers clear and reasonably concise. Do not use markdown headers.`;

async function getLiveContextBlock(guild) {
  const lines = [];

  if (guild) {
    lines.push(`Server: ${guild.name}, ${guild.memberCount} members.`);
  }

  if (guild) {
    try {
      const info = await getCachedServerInfo(guild.id);
      if (info) {
        const parts = [];
        if (info.CurrentPlayers != null && info.MaxPlayers != null) {
          parts.push(`${info.CurrentPlayers}/${info.MaxPlayers} players online`);
        }
        if (info.JoinKey) parts.push(`join code ${info.JoinKey}`);
        if (parts.length) lines.push(`Live ER:LC server: ${parts.join(', ')}.`);
      }
    } catch {
      // ER:LC API down/unconfigured
    }
  }

  if (!lines.length) return '';
  return `Current live info: ${lines.join(' ')}`;
}

module.exports = { SCOPE_RULES, getLiveContextBlock };