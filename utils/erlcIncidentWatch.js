// ER:LC incident watch: detects unexpected session drops (players fall
// to zero without a planned shutdown) and recoveries, using the same
// online logic as the session panel (override wins, else players >= 1).
// On an unexpected drop it alerts the session channel; on recovery it
// opens a fresh session thread there. Planned shutdowns (web/Discord
// shutdown sets the override to 'offline') do not alert.
// Started from core/timers.js. Fully defensive: never throws.
let mongoose = null;
try { mongoose = require('mongoose'); } catch { mongoose = null; }
let client = null;
try { ({ client } = require('../core/shared')); } catch { client = null; }
let getServerInfo = null;
try { ({ getServerInfo } = require('./erlc')); } catch { getServerInfo = null; }
let discordBuilders = null;
try { discordBuilders = require('discord.js'); } catch { discordBuilders = null; }
function v2Payload(text) {
  if (!discordBuilders?.ContainerBuilder) return { content: text };
  return { components: [new discordBuilders.ContainerBuilder().addTextDisplayComponents(new discordBuilders.TextDisplayBuilder().setContent(text))], flags: discordBuilders.MessageFlags.IsComponentsV2 };
}

let SessionPanel = null;
function panelModel() {
  if (!mongoose) return null;
  try {
    if (!SessionPanel) SessionPanel = mongoose.models.SessionPanelWatch || mongoose.model('SessionPanelWatch', new mongoose.Schema({}, { strict: false, collection: 'sessionpanels' }));
    return SessionPanel;
  } catch { return null; }
}

const state = new Map(); // guildId -> { status, badStreak, goodStreak, alertedAt }

function resolveSessionChannel(guild) {
  const byEnv = process.env.SESSION_CHANNEL_ID;
  if (byEnv) { const c = guild.channels.cache.get(byEnv); if (c?.isTextBased()) return c; }
  return guild.channels.cache.find((c) => c.isTextBased() && /session/i.test(c.name || ''))
    || guild.channels.cache.find((c) => c.isTextBased() && /announce/i.test(c.name || ''))
    || null;
}

async function checkGuild(guild) {
  const Model = panelModel();
  const panel = Model ? await Model.findOne({ guildId: guild.id }).select('statusOverride').lean().catch(() => null) : null;
  const override = panel?.statusOverride || null;
  let info = null;
  if (getServerInfo) info = await getServerInfo(guild.id, { Players: true }).catch(() => null);
  const players = info ? (Array.isArray(info.Players) ? info.Players.length : (info.CurrentPlayers ?? 0)) : null;
  const onlineNow = override === 'online' ? true : override === 'offline' ? false : (players || 0) >= 1;
  const planned = override === 'offline';

  const st = state.get(guild.id) || { status: 'unknown', badStreak: 0, goodStreak: 0 };
  if (st.status === 'unknown') { st.status = onlineNow ? 'online' : 'offline'; state.set(guild.id, st); return; }

  if (onlineNow) { st.goodStreak += 1; st.badStreak = 0; } else { st.badStreak += 1; st.goodStreak = 0; }

  if (st.status === 'online' && !onlineNow && st.badStreak >= 2) {
    st.status = 'offline';
    if (!planned) {
      const channel = resolveSessionChannel(guild);
      if (channel) {
        await channel.send(v2Payload(`## <:hazard:1516053028258451456> Session appears offline\nPlayer count dropped to ${players ?? 0} with no planned shutdown recorded. If the server was restarted manually, ignore this - the session thread will reopen when it's back.`)).catch(() => null);
        console.warn('[ErlcIncidentWatch] unexpected offline detected in', guild.id);
      }
    }
  } else if (st.status === 'offline' && onlineNow && st.goodStreak >= 2) {
    st.status = 'online';
    const channel = resolveSessionChannel(guild);
    if (channel) {
      try {
        const thread = await channel.threads.create({
          name: `Session - ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
          autoArchiveDuration: 1440,
          reason: 'ER:LC session back online',
        });
        const joinCode = info?.JoinKey || 'check the server listing';
        await thread.send(v2Payload(`## <a:checkmark:1482036290022015014> Session is back online\n${players ?? '?'} players in-game · Join code: \`${joinCode}\` - GG, have fun and keep it clean!`)).catch(() => null);
      } catch (e) { console.error('[ErlcIncidentWatch] thread create failed:', e.message); }
    }
  }
  state.set(guild.id, st);
}

async function tick() {
  try {
    if (!client || !mongoose || mongoose.connection.readyState !== 1) return;
    for (const guild of client.guilds.cache.values()) {
      await checkGuild(guild).catch((e) => console.error('[ErlcIncidentWatch] check failed:', e.message));
    }
  } catch {}
}

function start() {
  if (!client) { console.warn('[ErlcIncidentWatch] discord client unavailable - incident watch disabled.'); return; }
  setInterval(tick, 30000);
  console.log('[ErlcIncidentWatch] started (30s polling).');
}

module.exports = { start, _tick: tick };
