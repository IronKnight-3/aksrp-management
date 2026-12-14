const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags, MediaGalleryBuilder, MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize, EmbedBuilder } = require('discord.js');
const { SectionBuilder, ThumbnailBuilder } = require('@discordjs/builders');
const mongoose = require('mongoose');
const WatchdogAlert = require('../models/WatchdogAlert');
const erlc = require('./erlc');
const erlcPunishments = require('./erlcPunishments');

// ── Melonly-style watchdog: poll ER:LC KillLogs, flag likely Mass RDM /
// RDM / VDM patterns with AI, post an alert staff can action from.
//
// Fixes over the previous version (which silently never produced alerts):
//  1. It only ever checked client.guilds.cache.first() - an arbitrary
//     guild. If that guild had no ER:LC API key configured, every poll
//     threw "notConfigured", the old .catch(() => null) swallowed it, and
//     the watchdog quietly did nothing forever. It now checks every guild
//     the bot is in and skips ones without a key (logging once).
//  2. ALL ER:LC/Groq errors were swallowed silently. They are now logged
//     (throttled) so a bad API key / wrong channel / dead model is visible
//     in the console instead of looking like "watchdog is broken".
//  3. The Groq reply was parsed with a strict JSON.parse of the whole
//     message and max_tokens was 150 - a reasoning model spends that
//     budget thinking and returns empty/prose-wrapped text, which threw
//     and was treated as "nothing flagged". Now: response.ok is checked,
//     the first {...} block is extracted, max_tokens is 600, and the model
//     honors GROQ_MODEL like automod does.
//  4. First poll treated the entire kill-log backlog as brand new kills.
//     It now seeds the seen-set on first poll without alerting on old kills.
//  5. seenKills grew without bound and was shared across guilds. It is now
//     per-guild and pruned.
//  6. If the AI returned a target without a numeric Roblox ID, creating
//     the alert threw a validation error unhandled inside the interval.
//     The target is now resolved against the actual kill log, validated,
//     and failures are logged instead of crashing/skipping silently.
//  7. The alert channel was one hard-coded ID fetched globally. It now
//     resolves per-guild (guild config → WATCHDOG_CHANNEL_ID env → the
//     previous hard-coded ID) inside the guild being processed, and logs
//     loudly if the channel can't be fetched.

const DEFAULT_WATCHDOG_CHANNEL_ID = '1579531681126424676';
const _wdNameFallbackCache = new Map(); // guildId -> { channelId, at } (name-based fallback, 5 min)
// Poll cadence: kill logs + avatar/name scans every 20s (the avatar scan
// itself is TTL-cached per player, so the extra ticks mostly just catch
// new kills sooner). GUARD: tickRunning prevents overlap pile-ups if a
// slow ER:LC/Groq call outlasts the interval.
const POLL_MS = 20000;
// Watchdog tuning (Administration → Watchdog on the dashboard writes
// GuildConfig.settings.watchdog; env off-switches always win over the
// panel for the three scanners). Cached 30s per guild.
const DEFAULT_WATCHDOG_SETTINGS = { pollSeconds: 20, heuristicMinKills: 2, massMinKills: 3, heuristicWindowMinutes: 10, aiKills: true, avatarScan: true, avatarVision: true, nameScan: true, savezoneProtection: true, savezoneKick: true, savezoneRadius: 200 };
const _wdSettingsCache = new Map();
async function loadWatchdogSettings(guildId) {
  const now = Date.now();
  const hit = _wdSettingsCache.get(guildId);
  if (hit && now - hit.at < 30000) return hit.settings;
  let saved = {};
  try {
    const { getGuildConfig } = require('./guildConfig');
    const cfg = await getGuildConfig(guildId);
    if (cfg?.settings?.watchdog && typeof cfg.settings.watchdog === 'object' && !Array.isArray(cfg.settings.watchdog)) saved = cfg.settings.watchdog;
  } catch { /* defaults */ }
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.floor(n))) : d; };
  const bool = (v, d) => (v === undefined || v === null) ? d : !!v;
  const settings = {
    pollSeconds: num(saved.pollSeconds, DEFAULT_WATCHDOG_SETTINGS.pollSeconds, 10, 300),
    heuristicMinKills: num(saved.heuristicMinKills, DEFAULT_WATCHDOG_SETTINGS.heuristicMinKills, 2, 20),
    massMinKills: num(saved.massMinKills, DEFAULT_WATCHDOG_SETTINGS.massMinKills, 3, 50),
    heuristicWindowMinutes: num(saved.heuristicWindowMinutes, DEFAULT_WATCHDOG_SETTINGS.heuristicWindowMinutes, 1, 60),
    aiKills: bool(saved.aiKills, true),
    avatarScan: bool(saved.avatarScan, true) && process.env.WATCHDOG_AVATAR_SCAN !== 'off',
    avatarVision: bool(saved.avatarVision, true) && process.env.WATCHDOG_AVATAR_VISION !== 'off',
    nameScan: bool(saved.nameScan, true) && process.env.WATCHDOG_NAME_SCAN !== 'off',
    savezoneProtection: bool(saved.savezoneProtection, true) && process.env.WATCHDOG_SAVEZONE !== 'off',
    savezoneKick: bool(saved.savezoneKick, true) && process.env.WATCHDOG_SAVEZONE_KICK !== 'off',
    savezoneRadius: num(saved.savezoneRadius, DEFAULT_WATCHDOG_SETTINGS.savezoneRadius, 60, 600),
  };
  if (settings.massMinKills < settings.heuristicMinKills) settings.massMinKills = settings.heuristicMinKills + 1;
  _wdSettingsCache.set(guildId, { at: now, settings });
  return settings;
}
function evidenceButton(alertId) {
  return new ButtonBuilder().setCustomId(`watchdog_evidence:${alertId}`).setLabel('Evidence pack').setStyle(ButtonStyle.Secondary);
}
function caseButton(alertId) {
  return new ButtonBuilder().setCustomId(`watchdog_case:${alertId}`).setLabel('Open case').setStyle(ButtonStyle.Primary);
}
const SEEN_CAP = 5000;
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

// guildId -> { seeded: boolean, keys: Set<string> }
const guildState = new Map();
// guildId -> timestamp of last logged error (throttle console spam)
const lastErrorLogAt = new Map();
const loggedNotConfigured = new Set();

function stateForGuild(guildId) {
  if (!guildState.has(guildId)) guildState.set(guildId, { seeded: false, keys: new Set() });
  return guildState.get(guildId);
}

function logThrottled(key, message) {
  const now = Date.now();
  const last = lastErrorLogAt.get(key) || 0;
  if (now - last < 15 * 60 * 1000) return;
  lastErrorLogAt.set(key, now);
  console.error(message);
}

function pruneSeenKeys(keys) {
  if (keys.size <= SEEN_CAP) return;
  const target = Math.floor(SEEN_CAP / 2);
  for (const key of keys) {
    if (keys.size <= target) break;
    keys.delete(key); // Sets iterate in insertion order - oldest first
  }
}

function extractJsonObject(text) {
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function analyzeKillsWithAI(recentKills) {
  if (!process.env.GROQ_API_KEY || recentKills.length === 0) return null;

  const logsText = recentKills.map(k => `Killer: ${k.Killer} | Killed: ${k.Killed} | Time: ${k.Timestamp}${k._loc ? ` | Location: ${k._loc}` : ''}`).join('\n');

  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content: 'You are an ER:LC moderation AI. Analyze these recent kill logs. Look for Mass RDM (one player killing multiple people rapidly), RDM, or suspicious patterns. Kills at spawn points, police/fire/DOT stations, the sheriff office, the jail or the hospital are especially suspicious (spawn/station camping) - flag those even for a single kill. If you detect a violation, reply in exactly this JSON format: {"flagged": true, "target": "KillerName:RobloxID", "type": "Mass RDM|RDM|VDM", "reason": "Short explanation"}. If it is normal gameplay, reply with {"flagged": false}.'
          },
          { role: 'user', content: logsText }
        ],
        max_tokens: 600
      })
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      logThrottled('groq-http', `[Watchdog] Groq API returned HTTP ${res.status}: ${body.slice(0, 300)}`);
      return null;
    }

    const data = await res.json().catch(() => null);
    const raw = data?.choices?.[0]?.message?.content?.trim() || '';
    const parsed = extractJsonObject(raw.replace(/^```(?:json)?\s*|```\s*$/g, '').trim());

    if (parsed?.flagged && parsed.target) return parsed;
    return null;
  } catch (e) {
    console.error('[Watchdog] AI Analysis Error:', e);
    return null;
  }
}

// The AI is told to answer "KillerName:RobloxID", but it may omit the ID or
// format it loosely. Resolve against the actual kill log (Killer is
// "Name:Id" there) before giving up.
function resolveTarget(aiResult, kills) {
  const raw = String(aiResult?.target || '').trim();
  let name = '';
  let id = '';

  const colon = raw.lastIndexOf(':');
  if (colon > 0) {
    name = raw.slice(0, colon).trim();
    id = raw.slice(colon + 1).replace(/\D/g, '');
  } else {
    name = raw;
  }

  if (!id && raw) {
    const hit = kills.find(k => {
      const killer = String(k.Killer || '');
      return killer === raw
        || killer.split(':')[0]?.toLowerCase() === name.toLowerCase()
        || (raw && killer.toLowerCase().startsWith(raw.toLowerCase()));
    });
    if (hit) {
      const parts = String(hit.Killer).split(':');
      if (!name) name = parts[0] || '';
      id = (parts[1] || '').replace(/\D/g, '');
    }
  }

  return { name: name || 'Unknown', id };
}

async function resolveWatchdogNameChannelIds(guild) {
  try {
    const cached = _wdNameFallbackCache.get(guild.id);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.channelId ? [cached.channelId] : [];
    const all = await guild.channels.fetch().catch(() => null);
    const coll = all || guild.channels.cache;
    const byName = [...coll.values()].filter((c) => c && typeof c.isTextBased === 'function' && c.isTextBased() && /watchdog/i.test(c.name || ''));
    byName.sort((a, b) => (botCanPost(b, guild) ? 1 : 0) - (botCanPost(a, guild) ? 1 : 0));
    const usable = byName.find((c) => botCanPost(c, guild));
    _wdNameFallbackCache.set(guild.id, { channelId: usable ? usable.id : null, at: Date.now() });
    return byName.slice(0, 2).map((c) => c.id);
  } catch { return []; }
}

async function watchdogChannelCandidates(client, guild) {
  let configuredId = null;
  let modLogId = null;
  try {
    const { getGuildConfig } = require('./guildConfig');
    const config = await getGuildConfig(guild.id);
    configuredId = config?.channels?.watchdogChannelId
      || config?.channels?.watchdogChannel
      || config?.settings?.watchdogChannelId
      || null;
    modLogId = config?.channels?.modLog || null;
  } catch { /* fall through to env/name/default */ }
  // Priority: dashboard-configured > env > channel NAMED like
  // "watchdog" > hardcoded default > mod-log channel (last resort so
  // an alert is never invisible just because the watchdog channel is
  // missing/unusable). The name match deliberately outranks the
  // hardcoded default: a stale-but-still-postable default ID used to
  // swallow alerts into the wrong/old channel while the real
  // #watchdog channel sat unused.
  const nameIds = await resolveWatchdogNameChannelIds(guild);
  const ids = [...new Set([configuredId, process.env.WATCHDOG_CHANNEL_ID, ...nameIds, DEFAULT_WATCHDOG_CHANNEL_ID, modLogId].filter(Boolean))];
  const candidates = [];
  for (const channelId of ids) {
    const channel = await guild.channels.fetch(channelId).catch(() => null)
      || await client.channels.fetch(channelId).catch(() => null);
    if (channel && (typeof channel.isTextBased !== 'function' || channel.isTextBased())) candidates.push({ channel, channelId });
  }
  return { candidates, configuredId, firstId: ids[0] || DEFAULT_WATCHDOG_CHANNEL_ID };
}
function botCanPost(channel, guild) {
  try {
    const me = guild.members?.me;
    if (!me || typeof channel.permissionsFor !== 'function') return true; // unknown - try anyway
    return channel.permissionsFor(me).has(['ViewChannel', 'SendMessages']);
  } catch { return true; }
}
async function resolveWatchdogChannel(client, guild) {
  // First fetchable candidate the bot can actually POST to wins.
  // Fetchable-but-no-permission (or stale-config) channels previously
  // poisoned every alert: the send threw Missing Access, the poster
  // swallowed it, and alerts only ever reached the database/dashboard.
  const { candidates, configuredId, firstId } = await watchdogChannelCandidates(client, guild);
  if (!candidates.length) return { channel: null, channelId: firstId };
  const chosen = candidates.find((c) => botCanPost(c.channel, guild)) || candidates[0];
  if (chosen.channelId !== configuredId) {
    console.warn(`[Watchdog] ${guild.name}: watchdog channel ${configuredId || '(none configured)'} unusable (unfetchable or no bot post permission) - using ${chosen.channelId}. Fix it in Administration \u2192 Discord channels.`);
  }
  return chosen;
}
// Deliver an alert message with retries: Components V2 first, then a
// legacy embed fallback (always accepted when the bot can post),
// across every candidate channel (permission-passing ones first).
// Failures are logged with the Discord error code so a broken
// channel/permission is visible in the host console instead of
// silently eating alerts.
async function deliverWatchdogMessage(client, guild, container, legacyPayload) {
  const { candidates, firstId } = await watchdogChannelCandidates(client, guild);
  if (!candidates.length) {
    console.error(`[Watchdog] ${guild.name}: no fetchable watchdog channel (tried ${firstId}). Alert saved to the database only.`);
    return null;
  }
  const ordered = [...candidates].sort((a, b) => (botCanPost(b.channel, guild) ? 1 : 0) - (botCanPost(a.channel, guild) ? 1 : 0));
  let lastErr = null;
  for (const { channel, channelId } of ordered) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const msg = await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
        console.log(`[Watchdog] ${guild.name}: alert posted to #${channel.name} (message ${msg.id}).`);
        return { msg, channel };
      } catch (err) {
        lastErr = err;
        console.error(`[Watchdog] ${guild.name}: alert post to ${channelId} failed (code ${err.code || '?'}): ${err.message}`);
      }
      if (legacyPayload) {
        try {
          const msg = await channel.send(legacyPayload);
          console.warn(`[Watchdog] ${guild.name}: alert posted via legacy fallback to #${channel.name} (message ${msg.id}).`);
          return { msg, channel };
        } catch (err) {
          lastErr = err;
          console.error(`[Watchdog] ${guild.name}: legacy alert post to ${channelId} also failed (code ${err.code || '?'}): ${err.message}`);
        }
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 2000));
    }
  }
  console.error(`[Watchdog] ${guild.name}: watchdog alert could not be posted to any candidate channel. Last error (code ${lastErr?.code || '?'}): ${lastErr?.message || 'unknown'} - check the bot role's View/Send permissions on the watchdog channel.`);
  return null;
}
// Two rows, never one: a select menu spans the full row width, so
// buttons placed beside it exceed the layout width (Discord errors
// COMPONENT_LAYOUT_WIDTH_EXCEEDED on every component after the select).
function alertActionRows(guild, alertId) {
  return [
    new ActionRowBuilder().addComponents(buildWatchdogSelectMenu(guild, alertId)),
    new ActionRowBuilder().addComponents(evidenceButton(alertId), caseButton(alertId)),
  ];
}

// Roblox head-and-shoulders headshot URL for the alert thumbnail.
// Fetched server-side (the thumbnails API sends no CORS headers, which
// only matters in browsers); cached 10 min per user id, nulls included.
const _headshotCache = new Map();
async function robloxHeadshotUrl(userId) {
  const id = String(userId || '');
  if (!/^\d+$/.test(id)) return null;
  const hit = _headshotCache.get(id);
  if (hit && Date.now() - hit.at < 600000) return hit.url;
  let url = null;
  try {
    const r = await fetch(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${id}&size=150x150&format=Png&isCircular=false`, { signal: AbortSignal.timeout(4000) });
    if (r.ok) {
      const d = await r.json().catch(() => null);
      url = d?.data?.find?.((it) => String(it.targetId) === id)?.imageUrl || null;
    }
  } catch { /* no thumbnail */ }
  _headshotCache.set(id, { url, at: Date.now() });
  if (_headshotCache.size > 500) _headshotCache.clear();
  return url;
}

// ── Avatar watchdog ────────────────────────────────────────────────────
// Scans online ER:LC players' Roblox avatars for inappropriate items:
// equipped asset names are checked against a built-in default blocklist
// (racist/hate slurs, misogynistic terms, sexual terms, profanity and
// non-human features such as animal ears/heads/tails - override with
// WATCHDOG_AVATAR_BLOCKLIST=term1,term2) and, when a Groq key is set,
// the full-body avatar render is checked by a vision model
// (GROQ_VISION_MODEL; disable with WATCHDOG_AVATAR_VISION=off). Flags
// create a normal WatchdogAlert (alertType "Inappropriate Avatar") for
// staff review - nothing is punished automatically. Per-player scans
// are cached 5 min and an avatar alert dedupes for 7 days per player.
const AVATAR_SCAN_TTL_MS = 300000;
const AVATAR_ALERT_DEDUPE_MS = 7 * 86400000;
const _avatarScanAt = new Map(); // `${guildId}:${robloxId}` -> last scan ts
const _fullBodyCache = new Map();
async function robloxFullBodyUrl(userId, size = '352x352') {
  const id = String(userId || '');
  if (!/^\d+$/.test(id)) return null;
  const cacheKey = `${id}|${size}`;
  const hit = _fullBodyCache.get(cacheKey);
  if (hit && Date.now() - hit.at < 600000) return hit.url;
  let url = null;
  try {
    const r = await fetch(`https://thumbnails.roblox.com/v1/users/avatar?userIds=${id}&size=${size}&format=Png&isCircular=false`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const d = await r.json().catch(() => null);
      url = d?.data?.find?.((it) => String(it.targetId) === id)?.imageUrl || null;
    }
  } catch { /* no thumbnail */ }
  // Only cache successes: a Pending/no-image thumbnail must not block
  // the vision check for the next 10 minutes.
  if (url) {
    _fullBodyCache.set(cacheKey, { url, at: Date.now() });
    if (_fullBodyCache.size > 500) _fullBodyCache.clear();
  }
  return url;
}

async function robloxAvatarAssets(userId) {
  const id = String(userId || '');
  if (!/^\d+$/.test(id)) return [];
  try {
    const r = await fetch(`https://avatar.roblox.com/v1/users/${id}/avatar`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) { logThrottled('avatar-assets-http', `[Watchdog] Roblox avatar API for ${id} returned HTTP ${r.status} - avatar item scan skipped for this player.`); return []; }
    const d = await r.json().catch(() => null);
    return Array.isArray(d?.assets) ? d.assets.map((a) => ({ id: a.id, name: String(a.name || ''), type: a.assetType?.name || 'Item' })) : [];
  } catch (e) { logThrottled('avatar-assets-err', `[Watchdog] Roblox avatar fetch failed for ${id}: ${e.message}`); return []; }
}

async function robloxProfileNames(userId) {
  const id = String(userId || '');
  if (!/^\d+$/.test(id)) return [];
  try {
    const r = await fetch(`https://users.roblox.com/v1/users/${id}`, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) return [];
    const d = await r.json().catch(() => null);
    return [d?.name, d?.displayName].filter(Boolean);
  } catch { return []; }
}

// ── Suspicious Roblox name check ─────────────────────────────────────────
// Flags names containing reserved/targeting words - names BEGINNING
// with "all"/"everyone"/"others", plus staff titles anywhere - which
// can interfere with admin
// commands that target every player at once. Override the token set
// with WATCHDOG_NAME_BLOCKLIST=a,b,c; disable with WATCHDOG_NAME_SCAN=off.
const SUSPICIOUS_NAME_TOKENS = new Set(['all', 'everyone', 'everybody', 'others', 'here', 'me', 'self', 'staff', 'admin', 'administrator', 'moderator', 'mod', 'owner', 'system', 'console', 'server', 'roblox', 'erlc', 'every1']);
function suspiciousNameTokens() {
  const env = String(process.env.WATCHDOG_NAME_BLOCKLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const raw = env.length ? env : [...SUSPICIOUS_NAME_TOKENS];
  const out = new Set();
  for (const t of raw) { const toks = avatarTokens(t); if (toks.length) out.add(toks.join(' ')); }
  return out;
}
function suspiciousNameHit(names) {
  const set = suspiciousNameTokens();
  // Targeting words flag only at the START of the name ("All...",
  // "Everyone...", "Others...") - "Allen", "xXAllXx", "NotEveryone" pass.
  const beginWords = ['all', 'everyone', 'everybody', 'others', 'every1']
    .map((w) => avatarTokens(w).join(''))
    .filter((w) => set.has(w));
  const anywhere = new Set([...set].filter((t) => !beginWords.includes(t)));
  for (const n of names) {
    if (!n) continue;
    const raw = String(n).trim().replace(/^[^A-Za-z0-9]+/, '');
    const tokens = avatarTokens(raw);
    for (const w of beginWords) {
      if (tokens[0] === w) return { token: w, matched: raw };
      const lead = raw.match(/^[A-Za-z]+/)?.[0];
      if (lead && avatarTokens(lead).join('') === w) return { token: w, matched: raw };
    }
    for (const t of tokens) {
      if (anywhere.has(t)) return { token: t, matched: raw };
    }
  }
  return null;
}

// ── Avatar blocklist matching ──────────────────────────────────────────
// Matching is token-based (camelCase split + leetspeak-normalized), NOT
// raw substring - otherwise legit items false-flag ("grape" contains
// "rape", "document" contains "cum", "ponytail" contains "tail").
const AVATAR_ANIMALS = new Set(['cat', 'dog', 'bunny', 'rabbit', 'fox', 'wolf', 'bear', 'mouse', 'rat', 'hamster', 'squirrel', 'deer', 'moose', 'goat', 'sheep', 'cow', 'pig', 'horse', 'shark', 'dinosaur', 'dino', 'dragon', 'lion', 'tiger', 'leopard', 'cheetah', 'monkey', 'gorilla', 'ape', 'frog', 'toad', 'chicken', 'duck', 'duckling', 'kitty', 'kitten', 'puppy', 'chick', 'owl', 'bird', 'eagle', 'panda', 'koala', 'raccoon', 'skunk', 'otter', 'beaver', 'hedgehog', 'bat', 'spider', 'snake', 'lizard', 'turtle', 'fish', 'octopus', 'squid', 'starfish']);
function avatarTokens(s) {
  const leet = { '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's', '6': 'g', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's' };
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '') // tête -> tete (foreign asset names still tokenize)
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[01345789@$]/g, (c) => leet[c] || c)
    .split(/[^a-z]+/)
    .filter(Boolean);
}
// Scoped to head/face-type items only (a grotesque/meme face worn AS
// the head), so innocent names elsewhere ("Ugly Sweater" shirt) pass.
const HEAD_ONLY_BAD_TOKENS = new Set(['ugly', 'weird', 'derpy', 'goofy', 'meme', 'troll', 'rage', 'wojak', 'creepy', 'creepypasta', 'horror', 'scary', 'spooky', 'eerie', 'grotesque', 'distorted', 'deformed', 'scream', 'screaming', 'nightmare', 'ghoul', 'mutant', 'haunted', 'jumpscare', 'terrifying', 'uncanny', 'disturbing']);
// Cartoon/mascot characters worn as full-body morphs or heads
// ("happy patrick - Torse", a SpongeBob DynamicHead...). Scoped in
// the matcher to body-part/head/hat types or costume-like names, so
// cartoon PRINTS on shirts/pants/backpacks never flag.
const MASCOT_CHARACTER_TOKENS = new Set(['patrick', 'spongebob', 'sponge', 'squidward', 'mickey', 'minnie', 'goofy', 'donald', 'daisy', 'pluto', 'sonic', 'pikachu', 'mario', 'luigi', 'peach', 'yoshi', 'kirby', 'stitch', 'pooh', 'piglet', 'tigger', 'eeyore', 'kermit', 'elmo', 'scooby', 'krusty', 'bart', 'homer', 'marge', 'lisa', 'maggie', 'simpsons', 'minion', 'minions', 'shrek', 'fiona', 'donkey']);
function avatarNameMatchesBlocklist(name, terms, assetType = '') {
  const tokens = avatarTokens(name);
  if (!tokens.length) return false;
  for (const term of terms) {
    const tt = avatarTokens(term);
    if (!tt.length) continue;
    if (tt.length === 1) {
      const t = tt[0];
      if (tokens.includes(t)) return true;
      if (t.length >= 5 && tokens.some((tok) => tok.startsWith(t) || tok.endsWith(t))) return true;
    } else {
      outer: for (let i = 0; i + tt.length <= tokens.length; i++) {
        for (let j = 0; j < tt.length; j++) { if (tokens[i + j] !== tt[j]) continue outer; }
        return true;
      }
    }
  }
  // Non-human / grotesque feature patterns. The asset TYPE matters:
  // a head/face item whose name mentions an animal (a "Rubber Duck"
  // DynamicHead) replaces the player's actual head, which the old
  // adjacency-only check missed - it required the animal token to sit
  // immediately before head/ears, so innocuous names slipped through
  // ("...creepy horror human - Dynamic Head" has no animal token at
  // all, and a bare "Duck" Head asset never matched either).
  const typeKey = String(assetType || '').toLowerCase().replace(/[^a-z]/g, '');
  const isHeadType = typeKey === 'head' || typeKey.endsWith('head') || typeKey.startsWith('face');
  const animalPresent = tokens.some((t) => AVATAR_ANIMALS.has(t));
  const featurePresent = tokens.some((t) => ['head', 'face', 'mask', 'ears', 'ear', 'tail', 'onesie', 'costume', 'hood', 'headband', 'beak'].includes(t));
  if (animalPresent && featurePresent) return true;
  if (animalPresent && (isHeadType || typeKey === 'hat')) return true;
  // Cartoon/mascot character worn as a body part/head (full-body
  // morphs like "happy patrick - Torso") or in a costume-named item.
  // Prints on clothing (shirt/pants/backpack accessory types) pass.
  const isBodyPartType = isHeadType || typeKey === 'hat' || ['torso', 'leftarm', 'rightarm', 'leftleg', 'rightleg'].includes(typeKey);
  if (tokens.some((t) => MASCOT_CHARACTER_TOKENS.has(t)) && (isBodyPartType || tokens.some((t) => ['costume', 'morph', 'mascot', 'onesie', 'full'].includes(t)))) return true;
  if (tokens.includes('mascot') && (isBodyPartType || tokens.includes('costume') || tokens.includes('morph'))) return true;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === 'tail' && tokens[i - 1] !== 'pony' && tokens[i - 1] !== 'pigtail') return true;
  }
  if (isHeadType && tokens.some((t) => HEAD_ONLY_BAD_TOKENS.has(t))) return true;
  return false;
}

// Built-in defaults (used unless WATCHDOG_AVATAR_BLOCKLIST is set on the
// bot host, which replaces this list). Categories: sexual/explicit,
// profanity/insults, racist & hate slurs, misogynistic/gendered slurs,
// non-human creatures/features. Token-matched, so innocent words that
// merely contain a term as a substring (grape, document, ponytail,
// Essex, title) do not flag.
const DEFAULT_AVATAR_BLOCKLIST = [
  // sexual / explicit
  'sex', 'sexual', 'sexually', 'sexy', 'porn', 'porno', 'pornographic', 'pornography', 'pornstar', 'pornhub',
  'nude', 'naked', 'nudes', 'nudity', 'boob', 'boobs', 'tit', 'tits', 'breast', 'breasts', 'nipple', 'nipples',
  'vagina', 'penis', 'erection', 'erect', 'horny', 'erotic', 'erotica', 'fetish', 'bdsm', 'masturbate',
  'masturbating', 'masturbation', 'semen', 'sperm', 'cum', 'cumshot', 'orgasm', 'stripper', 'strippers',
  'onlyfans', 'nsfw', 'hentai', 'ecchi', 'intercourse', 'rape', 'rapist', 'pedophile', 'paedophile', 'pedo',
  'loli', 'shota', 'incest', 'bestiality', 'zoophilia',
  // profanity / insults
  'fuck', 'fucked', 'fucking', 'fucker', 'fuckers', 'motherfucker', 'fuckboy', 'fuckface', 'shit', 'shits',
  'bullshit', 'shitty', 'asshole', 'assholes', 'bastard', 'bastards', 'dick', 'dickhead', 'dickwad', 'cock',
  'cockhead', 'prick', 'pussy', 'bollocks', 'bugger', 'wanker', 'tosser', 'arsehole', 'dumbass', 'jackass',
  'fatass', 'cunt', 'cuntface', 'twat',
  // racist / hate slurs
  'nigger', 'niggers', 'nigga', 'niggas', 'nignog', 'sandnigger', 'wetback', 'beaner', 'chink', 'chingchong',
  'ching chong', 'gook', 'zipperhead', 'spic', 'kike', 'kikes', 'hymie', 'raghead', 'towelhead', 'coon', 'coons',
  'darkie', 'darky', 'darkies', 'pickaninny', 'mammy', 'redskin', 'redskins', 'squaw', 'injun', 'jap', 'japs',
  'paki', 'pakis', 'abbo', 'boong', 'pikey', 'halfbreed', 'nazi', 'nazis', 'hitler', 'swastika', 'sieg heil',
  'heil hitler', 'white power', 'master race', 'kkk', 'klansman', 'aryan',
  // misogynistic / gendered & other slurs
  'bitch', 'bitches', 'bitchy', 'whore', 'whores', 'slut', 'sluts', 'slutty', 'thot', 'bimbo', 'feminazi',
  'gold digger', 'tranny', 'trannies', 'shemale', 'ladyboy', 'ladyboys', 'dyke', 'dykes', 'faggot', 'faggots',
  'fag', 'fags', 'retard', 'retarded', 'retards', 'sperg', 'spaz', 'mongoloid', 'mong', 'cripple',
  // non-human creatures & features
  'furry', 'furries', 'fursona', 'anthro', 'neko', 'kemonomimi', 'beastman', 'monster', 'monsters', 'zombie',
  'zombies', 'alien', 'aliens', 'goblin', 'goblins', 'orc', 'orcs', 'werewolf', 'vampire', 'vampires', 'demon',
  'demons', 'demonic', 'devil', 'devils', 'dragon', 'dragons', 'robot', 'robots', 'robotic', 'android',
  'androids', 'cyborg', 'mech', 'animal', 'animals', 'paw', 'paws', 'hoof', 'hooves', 'snout', 'muzzle',
  'whiskers', 'fangs', 'claw', 'claws',
  'horror', 'creepy', 'creepypasta', 'scary', 'spooky', 'eerie', 'grotesque', 'distorted', 'deformed',
  'mutant', 'ghoul', 'nightmare', 'haunted', 'jumpscare', 'terrifying', 'uncanny', 'disturbing',
  'scream', 'screaming', 'scream face', 'screaming face', 'horror face', 'scary face',
];
function avatarBlocklistTerms() {
  const env = String(process.env.WATCHDOG_AVATAR_BLOCKLIST || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return env.length ? env : DEFAULT_AVATAR_BLOCKLIST;
}

// Vision quota guardrails: Groq's free tier caps tokens/day (TPD), and
// a full avatar scan used to burn it by midday — one vision call per
// player per scan cycle, same outfit every time. Two brakes: (1) a
// 429 sets a cooldown until the quota resets instead of retrying (and
// logging) on every following scan; (2) avatar verdicts are cached
// per (user, asset set), so an unchanged outfit costs zero tokens on
// repeat scans. The deterministic name scan always runs regardless.
let groqVisionCooldownUntil = 0;
let geminiVisionCooldownUntil = 0;
let githubVisionCooldownUntil = 0;
let openrouterVisionCooldownUntil = 0;
const _visionVerdictCache = new Map();

// Shared vision call: send one image + prompt pair, expect a JSON
// {flagged, reason} reply. Returns the parsed object, or null when vision
// is unavailable (no key / HTTP error / unparseable). Never throws.
// Provider order (each env-gated, each its own quota): Gemini
// (GEMINI_VISION_MODEL, else gemini-3.5-flash-lite, 500/day free) ->
// GitHub Models (GITHUB_MODELS_TOKEN, GITHUB_VISION_MODEL else
// gpt-4o-mini, 150/day free per model) -> OpenRouter
// (OPENROUTER_API_KEY, OPENROUTER_VISION_MODEL else a :free vision
// model, 50/day) -> Groq (GROQ_VISION_MODEL env, else qwen/qwen3.8-27b;
// llama-4-scout shut down Jul 2026, qwen3.6-27b Sep 2026). Each provider
// has its own 429 cooldown; a failure on one falls through to the next
// instead of disabling vision outright.
async function analyzeImageWithVision({ systemPrompt, userText, imageUrl, logTag = 'vision' }) {
  const hasGemini = !!process.env.GEMINI_API_KEY;
  const hasGithub = !!process.env.GITHUB_MODELS_TOKEN;
  const hasOpenRouter = !!process.env.OPENROUTER_API_KEY;
  if ((!hasGemini && !hasGithub && !hasOpenRouter && !process.env.GROQ_API_KEY) || !imageUrl) {
    if (!imageUrl && (hasGemini || hasGithub || hasOpenRouter || process.env.GROQ_API_KEY)) logThrottled(`${logTag}-noimage`, `[Watchdog] ${logTag}: no image URL to analyse (thumbnail fetch failed).`);
    return null;
  }
  // Attempt order: Gemini (free tier, own quota) -> GitHub Models
  // (free tier, 150/day per model) -> OpenRouter :free models (50/day)
  // -> Groq env model -> Groq default model. Providers on cooldown are
  // skipped silently; every key is optional/env-gated.
  const attempts = [];
  if (hasGemini) attempts.push({ name: 'Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: process.env.GEMINI_API_KEY, model: String(process.env.GEMINI_VISION_MODEL || 'gemini-3.5-flash-lite').trim(), modelEnv: 'GEMINI_VISION_MODEL', cooldown: () => geminiVisionCooldownUntil, setCooldown: (t) => { geminiVisionCooldownUntil = t; } });
  if (hasGithub) attempts.push({ name: 'GitHub Models', baseUrl: 'https://models.github.ai/inference', apiKey: process.env.GITHUB_MODELS_TOKEN, model: String(process.env.GITHUB_VISION_MODEL || 'gpt-4o-mini').trim(), modelEnv: 'GITHUB_VISION_MODEL', cooldown: () => githubVisionCooldownUntil, setCooldown: (t) => { githubVisionCooldownUntil = t; } });
  if (hasOpenRouter) attempts.push({ name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY, model: String(process.env.OPENROUTER_VISION_MODEL || 'google/gemma-3-27b-it:free').trim(), modelEnv: 'OPENROUTER_VISION_MODEL', cooldown: () => openrouterVisionCooldownUntil, setCooldown: (t) => { openrouterVisionCooldownUntil = t; } });
  if (process.env.GROQ_API_KEY) for (const m of [...new Set([process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b', 'qwen/qwen3.8-27b'].map((x) => String(x).trim()).filter(Boolean))]) attempts.push({ name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: process.env.GROQ_API_KEY, model: m, modelEnv: 'GROQ_VISION_MODEL', cooldown: () => groqVisionCooldownUntil, setCooldown: (t) => { groqVisionCooldownUntil = t; } });
  for (const attempt of attempts) {
    if (Date.now() < attempt.cooldown()) continue; // quota cooldown: try next provider, stay silent
    const model = attempt.model;
    try {
      const res = await fetch(`${attempt.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${attempt.apiKey}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 300,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: [
              { type: 'text', text: userText },
              { type: 'image_url', image_url: { url: imageUrl } }
            ] }
          ]
        })
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        if (res.status === 404) {
          logThrottled(`${logTag}-model404`, `[Watchdog] ${logTag}: ${attempt.name} vision model ${model} unavailable (HTTP 404) - trying next provider/model. Check ${attempt.modelEnv} on the bot host.`);
          continue;
        }
        if (res.status === 429) {
          const retryAfter = parseInt(res.headers.get('retry-after') || '', 10);
          const now = Date.now();
          const midnight = new Date(now); midnight.setUTCHours(24, 0, 0, 0);
          const until = (Number.isFinite(retryAfter) && retryAfter > 0)
            ? now + Math.min(retryAfter, 86400) * 1000
            : midnight.getTime() + 60000;
          attempt.setCooldown(until);
          logThrottled(`${logTag}-429`, `[Watchdog] ${logTag}: ${attempt.name} rate limit (HTTP 429) - ${attempt.name} vision paused until ${new Date(until).toISOString()}, falling through to next provider; deterministic avatar checks continue.`);
          continue;
        }
        logThrottled(`${logTag}-http`, `[Watchdog] ${logTag}: ${attempt.name} HTTP ${res.status}: ${body.slice(0, 200)} (check ${attempt.name} vision model/key env)`);
        continue;
      }
      const data = await res.json().catch(() => null);
      const raw = data?.choices?.[0]?.message?.content?.trim() || '';
      return extractJsonObject(raw.replace(/^```(?:json)?\s*|```\s*$/g, '').trim());
    } catch (e) {
      logThrottled(`${logTag}-err`, `[Watchdog] ${logTag}: ${attempt.name} vision call failed: ${e.message}`);
      continue;
    }
  }
  return null;
}

async function analyzeAvatarWithVision(username, imageUrl, cacheKey = null) {
  if (cacheKey && _visionVerdictCache.has(cacheKey)) return _visionVerdictCache.get(cacheKey);
  const parsed = await analyzeImageWithVision({
    logTag: 'avatar-vision',
    imageUrl,
    systemPrompt: 'You moderate a Roblox ER:LC realistic roleplay server and are shown a full-body Roblox avatar render of a player. Flag it if it is clearly inappropriate or unrealistic for a serious roleplay server: sexualized or nude-looking body/shirt/pants designs; explicit or offensive text or symbols on the avatar or clothing; gore; hate or extremist symbols; obscene imagery; a non-human, animal, mascot, cartoon-object or creature head or face replacing a normal human head (for example an animal, duck, robot or monster head); a grotesque, horror, screaming or distorted meme face, head or body (unnaturally stretched or deformed features, creepy horror face, gaping mouth, bulging eyes) instead of a normal human face; or non-human body parts such as animal ears or tail, claws, hooves or a snout; or a cartoon mascot character worn as the body or head (for example a Patrick Star, SpongeBob, Mickey Mouse or Sonic style full-body costume with creature eyes, mouth or skin) - popular cartoon characters are still inappropriate here. Normal human faces, hair, hats, uniforms and realistic outfits are FINE even if plain or unfashionable, and a cartoon logo or print on a shirt, pants or backpack is FINE by itself. If inappropriate, reply exactly {"flagged": true, "reason": "short explanation"}. Otherwise reply {"flagged": false}.',
    userText: `Avatar of Roblox user ${username}. Is it clearly inappropriate per the rules?`,
  });
  const reason = parsed?.flagged ? String(parsed.reason || 'Inappropriate avatar (vision check).') : null;
  if (cacheKey && parsed) {
    if (_visionVerdictCache.size > 2000) _visionVerdictCache.clear();
    _visionVerdictCache.set(cacheKey, reason);
  }
  return reason;
}

// Vision-checks a ban-appeal evidence screenshot: does it support the
// appeal, or undermine it? Returns {flagged, note} or null (vision off).
async function analyzeAppealScreenshot(imageUrl, context = '') {
  const parsed = await analyzeImageWithVision({
    logTag: 'appeal-vision',
    imageUrl,
    systemPrompt: 'You moderate a Roblox ER:LC roleplay server and are shown a screenshot submitted as evidence with a ban appeal. Decide whether the screenshot SUPPORTS the appeal (shows the player was framed, in a different game, a mistaken identity, or otherwise not actually breaking the rules) or UNDERMINES it (shows them breaking rules, unrelated/stock/blank content, or a different person/game than claimed). Flag it ONLY if the screenshot undermines the appeal or clearly does not support it. If flagged, reply exactly {"flagged": true, "reason": "one short sentence why it undermines the appeal"}. Otherwise reply {"flagged": false, "reason": "one short sentence on what it shows and how it supports the appeal"}.',
    userText: `Ban appeal evidence screenshot${context ? ` (${context})` : ''}. Does it support the appeal?`,
  });
  if (!parsed) return null;
  const reason = String(parsed.reason || '').slice(0, 300);
  if (!reason) return null;
  return {
    flagged: !!parsed.flagged,
    note: parsed.flagged
      ? `AI vision: screenshot undermines the appeal - ${reason}`
      : `AI vision: screenshot appears to support the appeal - ${reason}`,
  };
}

// One-click evidence pack for a watchdog alert (the "Evidence pack"
// button on the alert card): flagged kills, alert history, avatar
// renders, matching in-game command/join log entries and the last
// known map position. Best-effort per section; never throws.
async function buildEvidencePack(guild, alert) {
  const lines = [];
  const targetId = String(alert.targetRobloxId || '');
  const targetName = String(alert.targetUsername || 'Unknown');
  lines.push(`**Target:** ${targetName}${targetId ? ` (\`${targetId}\`)` : ''}`);
  if (targetId) lines.push(`**Profile:** https://www.roblox.com/users/${targetId}/profile`);
  lines.push(`**Type:** ${alert.alertType || 'Alert'} · **Suggested punishment:** ${alert.suggestedPunishment || '-'} · **Status:** ${alert.status || 'pending'}`);
  if (alert.createdAt) lines.push(`**Flagged:** <t:${Math.floor(new Date(alert.createdAt).getTime() / 1000)}:R>`);
  if (alert.aiReason) lines.push(`**Reason:** ${String(alert.aiReason).slice(0, 600)}`);
  const kills = Array.isArray(alert.recentKills) ? alert.recentKills : [];
  if (kills.length) lines.push(`**Kills at flag time**\n\`\`\`\n${kills.slice(0, 10).join('\n').slice(0, 1200)}\n\`\`\``);
  if (targetId) {
    const past = await WatchdogAlert.countDocuments({ guildId: guild.id, targetRobloxId: targetId }).catch(() => 0);
    lines.push(`**Total watchdog alerts for this player:** ${past}`);
    const [fullBody, headshot] = await Promise.all([
      robloxFullBodyUrl(targetId).catch(() => null),
      robloxHeadshotUrl(targetId).catch(() => null),
    ]);
    if (fullBody) lines.push(`**Avatar render:** ${fullBody}`);
    if (headshot) lines.push(`**Headshot:** ${headshot}`);
  }
  const matchesTarget = (e) => {
    try {
      const s = JSON.stringify(e).toLowerCase();
      return (targetName && targetName !== 'Unknown' && s.includes(targetName.toLowerCase())) || (targetId && s.includes(targetId));
    } catch { return false; }
  };
  try {
    const logs = await erlc.getCommandLogs(guild.id).catch(() => []);
    const hits = (Array.isArray(logs) ? logs : []).filter(matchesTarget).slice(-8);
    if (hits.length) lines.push(`**Recent in-game commands mentioning them**\n\`\`\`\n${hits.map((e) => JSON.stringify(e).slice(0, 200)).join('\n').slice(0, 1400)}\n\`\`\``);
  } catch { /* best-effort */ }
  try {
    const logs = await erlc.getJoinLogs(guild.id).catch(() => []);
    const hits = (Array.isArray(logs) ? logs : []).filter(matchesTarget).slice(-5);
    if (hits.length) lines.push(`**Recent join-log entries**\n\`\`\`\n${hits.map((e) => JSON.stringify(e).slice(0, 200)).join('\n').slice(0, 1000)}\n\`\`\``);
  } catch { /* best-effort */ }
  try {
    const MapSample = mongoose.models.MapSample || mongoose.model('MapSample', new mongoose.Schema({}, { strict: false }));
    const sample = await MapSample.findOne({ guildId: guild.id }).sort({ at: -1 }).lean().catch(() => null);
    const pt = (sample?.points || []).find((p) => String(p?.n || '').toLowerCase() === targetName.toLowerCase());
    if (pt) lines.push(`**Last known map position:** x ${pt.x}, z ${pt.z}${sample?.at ? ` (sample <t:${Math.floor(new Date(sample.at).getTime() / 1000)}:R>)` : ''}`);
  } catch { /* best-effort */ }
  return lines.join('\n\n');
}

// Vision-checks a player-report evidence screenshot. Returns a short note
// for staff (or null when vision is off / nothing telling is visible).
// Never throws; the report flow proceeds regardless.
async function analyzeReportScreenshot(imageUrl, context = '') {
  const parsed = await analyzeImageWithVision({
    logTag: 'report-vision',
    imageUrl,
    systemPrompt: 'You moderate a Roblox ER:LC roleplay server and are shown a screenshot submitted as evidence with a player report. Describe briefly what the screenshot shows relevant to rule-breaking: RDM/VDM, exploiting/cheating, an inappropriate avatar or clothing, hateful/abusive chat text, or staff impersonation. Flag it ONLY if the image actually shows such a violation (or clearly supports the report). Normal gameplay, menus, damage-free scenes and blurry/blank images are NOT flagged. If flagged, reply exactly {"flagged": true, "reason": "one short sentence describing the violation visible in the screenshot"}. Otherwise reply {"flagged": false, "reason": "one short sentence describing what the screenshot shows"}.',
    userText: `Report evidence screenshot${context ? ` for this report: ${context}` : ''}. What rule violation, if any, does it show?`,
  });
  if (!parsed) return null;
  const reason = String(parsed.reason || '').slice(0, 300);
  if (!reason) return null;
  return parsed.flagged
    ? `AI vision: screenshot appears to show a violation - ${reason}`
    : `AI vision: no clear violation visible (${reason})`;
}

// ER:LC Players entries: "Username:RobloxId" strings or objects - mirror
// the dashboard API's parsing so both sides resolve the same id.
function parseAvatarPlayer(p) {
  if (!p) return { name: '', id: '' };
  if (typeof p === 'string') {
    const ci = p.lastIndexOf(':');
    if (ci > 0 && /^\d+$/.test(p.slice(ci + 1))) return { name: p.slice(0, ci), id: p.slice(ci + 1) };
    return { name: p, id: '' };
  }
  let id = p.RobloxId ?? p.robloxId ?? p.UserId ?? p.userId ?? p.Id ?? p.id ?? '';
  let name = p.Player || p.player || p.Username || p.username || p.Name || p.name || '';
  if (!id && typeof name === 'string') {
    const ci = name.lastIndexOf(':');
    if (ci > 0 && /^\d+$/.test(name.slice(ci + 1))) { id = name.slice(ci + 1); name = name.slice(0, ci); }
  }
  return { name: String(name || 'Unknown'), id: /^\d+$/.test(String(id)) ? String(id) : '' };
}

async function resolveOnDutyRoleId(guild) {
  let id = null;
  try { id = require('./shifts').ON_DUTY_ROLE_ID; } catch { /* ignore */ }
  if (!id && process.env.ON_DUTY_ROLE_ID) id = process.env.ON_DUTY_ROLE_ID;
  if (id && !guild.roles.cache.has(id)) id = null;
  return id;
}

async function pingOnDutyRole(channel, guild) {
  const onDutyRoleId = await resolveOnDutyRoleId(guild);
  if (!onDutyRoleId) return;
  try {
    const ping = await channel.send({ content: `<@&${onDutyRoleId}>`, allowedMentions: { roles: [onDutyRoleId] } });
    await ping.delete().catch(() => null);
  } catch { /* ping is best-effort */ }
}

function buildWatchdogSelectMenu(guild, alertId) {
  return new StringSelectMenuBuilder()
    .setCustomId(`watchdog_action_${alertId}`)
    .setPlaceholder('Select an action to take...')
    .addOptions([
      { label: 'Warn', value: 'warn', emoji: serverEmojiFor(guild, ['warn', 'warning'], FALLBACK_SERVER_EMOJIS.warn) },
      { label: 'Kick', value: 'kick', emoji: serverEmojiFor(guild, ['kick', 'boot']) },
      { label: 'Ban', value: 'ban', emoji: serverEmojiFor(guild, ['ban', 'hammer', 'gavel']) },
      { label: 'Teleport', value: 'teleport', emoji: serverEmojiFor(guild, ['teleport', 'rocket', 'warp', 'ship'], FALLBACK_SERVER_EMOJIS.teleport) },
      { label: 'Bolo', value: 'bolo', emoji: serverEmojiFor(guild, ['bolo', 'detective', 'spy', 'magnif'], FALLBACK_SERVER_EMOJIS.bolo) },
      { label: 'Dismiss', value: 'dismiss', emoji: serverEmojiFor(guild, ['xmark', 'dismiss', 'cancel'], FALLBACK_SERVER_EMOJIS.dismiss) }
    ].map((o) => o.emoji ? o : { label: o.label, value: o.value }));
}

async function postAvatarAlert(client, guild, alert, { title = 'Inappropriate Avatar', fullBodyUrl, flaggedAssets, repeatWindowCount, suggestedPunishment }) {
  const avatarUrl = await robloxHeadshotUrl(alert.targetRobloxId).catch(() => null);
  const headerSection = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<:hazard:1516053028258451456> **Watchdog Alert - ${title}**\n` +
      `**Target:** [${alert.targetUsername}](https://www.roblox.com/users/${alert.targetRobloxId}/profile) (\`${alert.targetRobloxId}\`)\n` +
      `> ${alert.aiReason}\n` +
      (repeatWindowCount > 0
        ? `> **Repeat offender:** alert #${repeatWindowCount + 1} in 7 days - suggested punishment: **${suggestedPunishment}**`
        : `> **Suggested punishment:** ${suggestedPunishment}`)
    ));
  if (avatarUrl) headerSection.setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl));

  const container = new ContainerBuilder();
  if (typeof container.setAccentColor === 'function') container.setAccentColor(0xe11d48);
  container.addSectionComponents(headerSection);
  if (fullBodyUrl) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(fullBodyUrl).setDescription(`Current avatar of ${alert.targetUsername}`)));
  }
  if (flaggedAssets && flaggedAssets.length) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Flagged items**\n\`\`\`\n${flaggedAssets.slice(0, 8).map((a) => `${a.type}: ${a.name} (${a.id})`).join('\n')}\n\`\`\``));
  }
  const onDutyRoleId = await resolveOnDutyRoleId(guild);
  if (onDutyRoleId) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# CC: <@&${onDutyRoleId}>`));
  }
  container.addActionRowComponents(...alertActionRows(guild, alert._id));

  const legacyEmbed = new EmbedBuilder()
    .setTitle(`Watchdog Alert - ${title}`.slice(0, 256))
    .setColor(0xe11d48)
    .setDescription((`**Target:** [${alert.targetUsername}](https://www.roblox.com/users/${alert.targetRobloxId}/profile) (\`${alert.targetRobloxId}\`)\n> ${alert.aiReason}\n` + (repeatWindowCount > 0
      ? `**Repeat offender:** alert #${repeatWindowCount + 1} in 7 days - suggested punishment: **${suggestedPunishment}**`
      : `**Suggested punishment:** ${suggestedPunishment}`)).slice(0, 4000));
  if (avatarUrl) legacyEmbed.setThumbnail(avatarUrl);
  if (flaggedAssets && flaggedAssets.length) legacyEmbed.addFields({ name: 'Flagged items', value: flaggedAssets.slice(0, 8).map((a) => `${a.type}: ${a.name} (${a.id})`).join('\n').slice(0, 1024) });
  const delivered = await deliverWatchdogMessage(client, guild, container, { embeds: [legacyEmbed], components: alertActionRows(guild, alert._id), allowedMentions: { parse: [] } });
  if (delivered) {
    alert.messageId = delivered.msg.id;
    await alert.save().catch(() => null);
    await pingOnDutyRole(delivered.channel, guild);
  }
}

async function scanAvatarsForGuild(client, guild) {
  if (process.env.WATCHDOG_AVATAR_SCAN === 'off') return;
  const wdSettings = await loadWatchdogSettings(guild.id).catch(() => null);
  if (wdSettings?.avatarScan === false) return;
  const blocklist = avatarBlocklistTerms();
  const visionOn = !!process.env.GROQ_API_KEY && process.env.WATCHDOG_AVATAR_VISION !== 'off' && wdSettings?.avatarVision !== false;
  const nameScanOn = process.env.WATCHDOG_NAME_SCAN !== 'off' && wdSettings?.nameScan !== false;
  if (!blocklist.length && !visionOn && !nameScanOn) {
    logThrottled(`avatar-idle-${guild.id}`, `[Watchdog] ${guild.name}: avatar scan idle - no blocklist terms configured and vision check off (set GROQ_API_KEY).`);
    return;
  }
  let data;
  try {
    data = await erlc.getServerInfo(guild.id, { Players: true });
  } catch (err) {
    if (!err?.notConfigured) logThrottled(`avatar-players-${guild.id}`, `[Watchdog] ${guild.name}: could not fetch Players for avatar scan: ${err.message}`);
    return;
  }
  const players = Array.isArray(data?.Players) ? data.Players : [];
  const seenIds = new Set();
  for (const p of players) {
    const { name, id } = parseAvatarPlayer(p);
    if (!id || seenIds.has(id)) continue;
    seenIds.add(id);
    const cacheKey = `${guild.id}:${id}`;
    if (Date.now() - (_avatarScanAt.get(cacheKey) || 0) < AVATAR_SCAN_TTL_MS) continue;
    _avatarScanAt.set(cacheKey, Date.now());
    if (_avatarScanAt.size > 2000) _avatarScanAt.clear();

    const dupFor = (alertType) => WatchdogAlert.findOne({
      guildId: guild.id, targetRobloxId: id, alertType,
      createdAt: { $gte: new Date(Date.now() - AVATAR_ALERT_DEDUPE_MS) }
    }).catch(() => null);

    // ── Suspicious-name check (in-game name + Roblox profile names) ──
    if (nameScanOn) {
      const profileNames = await robloxProfileNames(id).catch(() => []);
      const nameHit = suspiciousNameHit([name, ...profileNames]);
      if (nameHit && !(await dupFor('Suspicious Name'))) {
        const nameReason = `Roblox name "${nameHit.matched}" contains the reserved targeting word "${nameHit.token}" - names like this can interfere with admin commands that target every player at once. Ask them to change it.`;
        const nameRepeat = await WatchdogAlert.countDocuments({
          guildId: guild.id, targetRobloxId: id,
          createdAt: { $gte: new Date(Date.now() - 7 * 86400000) }
        }).catch(() => 0);
        const nameSuggested = nameRepeat >= 2 ? 'Ban' : nameRepeat === 1 ? 'Kick' : 'Warn';
        try {
          const nameAlert = await WatchdogAlert.create({
            guildId: guild.id,
            targetUsername: name || 'Unknown',
            targetRobloxId: id,
            alertType: 'Suspicious Name',
            aiReason: nameReason,
            recentKills: [],
            suggestedPunishment: nameSuggested,
            repeatWindowCount: nameRepeat,
            avatarEvidence: { nameToken: nameHit.token, matchedName: nameHit.matched, scannedAt: new Date() }
          });
          console.log(`[Watchdog] ${guild.name}: suspicious-name alert for ${name} (${id}) - ${nameReason}`);
          await postAvatarAlert(client, guild, nameAlert, { title: 'Suspicious Name', fullBodyUrl: null, flaggedAssets: [], repeatWindowCount: nameRepeat, suggestedPunishment: nameSuggested }).catch((err) => {
            console.error(`[Watchdog] ${guild.name}: suspicious-name alert post failed:`, err.message);
          });
        } catch (err) {
          console.error(`[Watchdog] ${guild.name}: failed to create suspicious-name alert for ${name} (${id}):`, err.message);
        }
      }
    }

    // ── Avatar item / vision check ──
    if (await dupFor('Inappropriate Avatar')) continue;

    const assets = await robloxAvatarAssets(id).catch(() => []);
    const flaggedAssets = blocklist.length ? assets.filter((a) => avatarNameMatchesBlocklist(a.name, blocklist, a.type)) : [];
    const fullBodyUrl = await robloxFullBodyUrl(id).catch(() => null);
    // Vision is the token-hungry check: skip it when the deterministic
    // name scan already flags this avatar (the alert fires either way),
    // and cache per outfit so repeat scans of an unchanged avatar are
    // free. No assets fetched -> no cache key (verdict may be stale).
    const visionCacheKey = assets.length ? `${id}:${assets.map((a) => a.id).sort().join(',')}` : null;
    // Vision gets a 256px render (far fewer image tokens on token-
    // capped providers); alert embeds keep the sharper 352px image.
    const visionUrl = (visionOn && !flaggedAssets.length && fullBodyUrl) ? await robloxFullBodyUrl(id, '256x256').catch(() => fullBodyUrl) : fullBodyUrl;
    const visionReason = (visionOn && !flaggedAssets.length) ? await analyzeAvatarWithVision(name, visionUrl, visionCacheKey).catch(() => null) : null;
    if (!flaggedAssets.length && !visionReason) continue;

    const reasonParts = [];
    if (flaggedAssets.length) reasonParts.push(`Blocklisted avatar item(s): ${flaggedAssets.slice(0, 5).map((a) => `${a.name} (${a.type}, ${a.id})`).join('; ')}.`);
    if (visionReason) reasonParts.push(`AI vision flagged the avatar render: ${visionReason}`);
    const reason = reasonParts.join(' ');

    const repeatWindowCount = await WatchdogAlert.countDocuments({
      guildId: guild.id, targetRobloxId: id,
      createdAt: { $gte: new Date(Date.now() - 7 * 86400000) }
    }).catch(() => 0);
    const suggestedPunishment = repeatWindowCount >= 2 ? 'Ban' : repeatWindowCount === 1 ? 'Kick' : 'Warn';

    let alert;
    try {
      alert = await WatchdogAlert.create({
        guildId: guild.id,
        targetUsername: name || 'Unknown',
        targetRobloxId: id,
        alertType: 'Inappropriate Avatar',
        aiReason: reason,
        recentKills: [],
        suggestedPunishment,
        repeatWindowCount,
        avatarEvidence: { flaggedAssets, visionReason, scannedAt: new Date() }
      });
    } catch (err) {
      console.error(`[Watchdog] ${guild.name}: failed to create avatar alert for ${name} (${id}):`, err.message);
      continue;
    }
    console.log(`[Watchdog] ${guild.name}: avatar alert for ${name} (${id}) - ${reason}`);
    await postAvatarAlert(client, guild, alert, { fullBodyUrl, flaggedAssets, repeatWindowCount, suggestedPunishment }).catch((err) => {
      console.error(`[Watchdog] ${guild.name}: avatar alert post failed:`, err.message);
    });
  }
}

// Server (custom guild) emojis for the alert action select - no unicode
// emoji. Resolved at runtime from the guild's own emoji list by name
// keyword (so kick/ban get proper server emojis if the guild has them
// uploaded), with known-good server emojis as fallbacks.
const FALLBACK_SERVER_EMOJIS = {
  warn: { id: '1516053028258451456', name: 'hazard' },
  teleport: { id: '1515840437091303557', name: 'plane' },
  bolo: { id: '1515840433547116685', name: 'id_card' },
  dismiss: { id: '1482372774684000306', name: 'xmark', animated: true },
};
function serverEmojiFor(guild, keywords, fallback) {
  try {
    const all = [...guild.emojis.cache.values()];
    for (const kw of keywords) {
      const hit = all.find((e) => e.name && e.name.toLowerCase().includes(kw));
      if (hit) return { id: hit.id, name: hit.name, ...(hit.animated ? { animated: true } : {}) };
    }
  } catch { /* fall through to fallback */ }
  return fallback || undefined;
}

// Full watchdog reset for a guild - used when the ER:LC server goes
// down or its kill log wipes. Clears seen-kill tracking (so the next
// successful poll re-seeds from the then-current log instead of
// analyzing a dead session's backlog) and the per-player avatar scan
// cache (everyone gets re-scanned fresh in the new session).
function resetWatchdogGuildState(guildId) {
  const state = stateForGuild(guildId);
  state.keys.clear();
  state.seeded = false;
  for (const key of _avatarScanAt.keys()) {
    if (key.startsWith(`${guildId}:`)) _avatarScanAt.delete(key);
  }
}

// ── Savezones ────────────────────────────────────────────────────────
// Killing inside (or right at) spawns/stations is treated harder than
// normal RDM: dedicated "Savezone Kill" alerts, a Kick floor on the
// suggested punishment, and an automatic in-game :kick when the killer
// is located inside the zone at detection time. Kill logs carry no
// coordinates, so kills are joined to live player positions at poll
// time (≤ poll interval later) - the victim's position says where they
// died, the killer's shows if they are camping the zone. Centres are
// ER:LC API coordinates (0-5355 px on the official postals map),
// derived from the erlc-tools :tpc stud list via the official
// conversion (LocationX = (z_studs + 5426.232)/2,
// LocationZ = (4641.842 − x_studs)/2) - station lobbies and their
// spawns merged, they sit metres apart.
const SAVEZONES = [
  { name: 'River City Police Station & Spawn', x: 2860, z: 3515 },
  { name: "Sheriff's Office & Spawn", x: 3563, z: 1378 },
  { name: 'DOT Headquarters & Spawn', x: 2328, z: 1799 },
  { name: 'River City Fire Station 1 & Spawn', x: 1255, z: 3541 },
  { name: 'Springfield Fire Station 2, Fire & Civilian Spawns', x: 4011, z: 1381 },
  { name: 'Fairview Fire Station 3 & Spawn', x: 1383, z: 709 },
  { name: 'River City Civilian Spawn', x: 1561, z: 3847 },
  { name: 'County Jail & Jail Spawn', x: 3494, z: 2853 },
  { name: 'Hospital', x: 2712, z: 3322 },
];
function savezoneAt(pos, radius) {
  if (!pos) return null;
  let best = null;
  for (const zn of SAVEZONES) {
    const d = Math.hypot(pos.x - zn.x, pos.z - zn.z);
    if (d <= radius && (!best || d < best.dist)) best = { name: zn.name, dist: Math.round(d), x: zn.x, z: zn.z };
  }
  return best;
}
function posLabel(pos) {
  if (!pos) return 'unknown position';
  const parts = [];
  if (pos.street) parts.push(pos.street);
  if (pos.postal) parts.push(`Postal ${pos.postal}`);
  if (pos.building) parts.push(`#${pos.building}`);
  return parts.length ? parts.join(' · ') : `map (${Math.round(pos.x)}, ${Math.round(pos.z)})`;
}
// Live positions by lowercased username from a Players fetch. Best
// effort: players without coordinates are simply absent.
async function fetchPlayerPositions(guildId) {
  const data = await erlc.getServerInfo(guildId, { Players: true });
  const map = new Map();
  const coord = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  for (const p of (Array.isArray(data?.Players) ? data.Players : [])) {
    if (!p || typeof p !== 'object') continue;
    const name = String(p.Player ?? p.player ?? p.Username ?? p.username ?? p.Name ?? p.name ?? '').trim();
    if (!name) continue;
    const loc = (p.Location && typeof p.Location === 'object') ? p.Location : p;
    const x = coord(loc.LocationX ?? loc.X ?? loc.x);
    const z = coord(loc.LocationZ ?? loc.Z ?? loc.z);
    if (x === null || z === null) continue;
    map.set(name.toLowerCase(), {
      x, z,
      postal: String(p.PostalCode ?? p.postal ?? '').trim(),
      street: String(p.StreetName ?? p.Street ?? p.street ?? '').trim(),
      building: String(p.Building ?? p.building ?? '').trim(),
    });
  }
  return map;
}
// Short location suffix for a kill line, from the positions joined at
// detection time (victim first - that's where the kill happened).
function killLocSuffix(k) {
  if (!k._killerPos && !k._victimPos) return '';
  const bits = [];
  if (k._victimPos) bits.push(`victim @ ${posLabel(k._victimPos)}`);
  if (k._killerPos) bits.push(`killer @ ${posLabel(k._killerPos)}`);
  return `(${bits.join('; ')})`;
}

async function postSavezoneAlert(client, guild, alert, { killsText, kickNote, repeatWindowCount, suggestedPunishment }) {
  const avatarUrl = await robloxHeadshotUrl(alert.targetRobloxId).catch(() => null);
  const headerSection = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<:hazard:1516053028258451456> **Watchdog Alert - Savezone Kill**\n` +
      `**Target:** [${alert.targetUsername}](https://www.roblox.com/users/${alert.targetRobloxId}/profile) (\`${alert.targetRobloxId}\`)\n` +
      `> ${alert.aiReason}\n` +
      (kickNote ? `> ${kickNote}\n` : '') +
      (repeatWindowCount > 0
        ? `> **Repeat offender:** alert #${repeatWindowCount + 1} in 7 days - suggested punishment: **${suggestedPunishment}**`
        : `> **Suggested punishment:** ${suggestedPunishment}`)
    ));
  if (avatarUrl) headerSection.setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl));
  const container = new ContainerBuilder();
  if (typeof container.setAccentColor === 'function') container.setAccentColor(0xe11d48);
  container
    .addSectionComponents(headerSection)
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Savezone kills**\n\`\`\`\n${String(killsText || '').slice(0, 1200)}\n\`\`\``));
  const onDutyRoleId = await resolveOnDutyRoleId(guild);
  if (onDutyRoleId) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# CC: <@&${onDutyRoleId}>`));
  }
  container.addActionRowComponents(...alertActionRows(guild, alert._id));
  const legacyEmbed = new EmbedBuilder()
    .setTitle('Watchdog Alert - Savezone Kill'.slice(0, 256))
    .setColor(0xe11d48)
    .setDescription((`**Target:** [${alert.targetUsername}](https://www.roblox.com/users/${alert.targetRobloxId}/profile) (\`${alert.targetRobloxId}\`)\n> ${alert.aiReason}\n` + (kickNote ? `> ${kickNote}\n` : '') + (repeatWindowCount > 0
      ? `**Repeat offender:** alert #${repeatWindowCount + 1} in 7 days - suggested punishment: **${suggestedPunishment}**`
      : `**Suggested punishment:** ${suggestedPunishment}`)).slice(0, 4000))
    .addFields({ name: 'Savezone kills', value: `\`\`\`\n${String(killsText || '').slice(0, 900)}\n\`\`\``.slice(0, 1024) });
  if (avatarUrl) legacyEmbed.setThumbnail(avatarUrl);
  const delivered = await deliverWatchdogMessage(client, guild, container, { embeds: [legacyEmbed], components: alertActionRows(guild, alert._id), allowedMentions: { parse: [] } });
  if (delivered) {
    alert.messageId = delivered.msg.id;
    await alert.save().catch(() => null);
    await pingOnDutyRole(delivered.channel, guild);
  }
}

async function processGuild(client, guild) {
  const state = stateForGuild(guild.id);

  let data;
  try {
    data = await erlc.getServerInfo(guild.id, { KillLogs: true });
  } catch (err) {
    if (err?.notConfigured) {
      if (!loggedNotConfigured.has(guild.id)) {
        loggedNotConfigured.add(guild.id);
        console.log(`[Watchdog] Skipping ${guild.name} (${guild.id}) - no ER:LC API key configured for this guild.`);
      }
      return;
    }
    resetWatchdogGuildState(guild.id);
    logThrottled(`erlc-${guild.id}`, `[Watchdog] ER:LC unreachable for ${guild.name} (${guild.id}): ${err.message} - watchdog state reset; will re-seed when the server is back.`);
    return;
  }

  const killLogs = Array.isArray(data?.KillLogs) ? data.KillLogs : [];

  // Server restarted / log wiped: KillLogs came back empty after having
  // entries - reset and let the seed branch below re-seed cleanly.
  if (state.seeded && killLogs.length === 0 && state.keys.size > 0) {
    resetWatchdogGuildState(guild.id);
    console.log(`[Watchdog] ${guild.name}: ER:LC kill log is empty (server reset?) - watchdog state reset, re-seeding.`);
  }

  // First poll for this guild: remember everything already in the log so
  // only kills that happen after startup are analyzed.
  if (!state.seeded) {
    for (const k of killLogs) state.keys.add(`${k.Timestamp}-${k.Killer}-${k.Killed}`);
    pruneSeenKeys(state.keys);
    state.seeded = true;
    console.log(`[Watchdog] ${guild.name}: seeded ${state.keys.size} existing kill(s); watching for new ones.`);
    await scanAvatarsForGuild(client, guild).catch((err) => console.error(`[Watchdog] ${guild.name}: avatar scan failed:`, err.message));
    return;
  }

  const newKills = killLogs.filter(k => {
    const key = `${k.Timestamp}-${k.Killer}-${k.Killed}`;
    if (state.keys.has(key)) return false;
    state.keys.add(key);
    return true;
  });
  pruneSeenKeys(state.keys);

  await scanAvatarsForGuild(client, guild).catch((err) => console.error(`[Watchdog] ${guild.name}: avatar scan failed:`, err.message));

  if (newKills.length === 0) return;

  console.log(`[Watchdog] ${guild.name}: ${newKills.length} new kill(s) detected - analyzing.`);
  const wdSettings = await loadWatchdogSettings(guild.id).catch(() => null);

  // ── Savezone join: where were these kills? Poll-time player positions
  // (≤ poll interval after the kill) are the best available proxy for
  // the kill location - kill logs carry no coordinates. The victim's
  // position says where they died (they may already have respawned at a
  // spawn, which the radius + killer-proximity checks account for);
  // the killer's position shows if they are camping a spawn/station.
  const savezoneKillerIds = new Set();
  if (wdSettings?.savezoneProtection !== false) {
    try {
      const posMap = await fetchPlayerPositions(guild.id).catch(() => new Map());
      const radius = wdSettings?.savezoneRadius || DEFAULT_WATCHDOG_SETTINGS.savezoneRadius;
      const groups = new Map(); // Killer string -> [{ k, killerZone, victimZone, zoneHit }]
      for (const k of newKills) {
        const killerName = String(k.Killer || '').split(':')[0];
        const victimName = String(k.Killed || '').split(':')[0];
        const killerPos = posMap.get(killerName.toLowerCase()) || null;
        const victimPos = posMap.get(victimName.toLowerCase()) || null;
        k._killerPos = killerPos;
        k._victimPos = victimPos;
        k._loc = killLocSuffix(k);
        const killerZone = savezoneAt(killerPos, radius);
        const victimZone = savezoneAt(victimPos, radius);
        let zoneHit = killerZone;
        if (!zoneHit && victimZone && killerPos) {
          const nearDist = Math.hypot(killerPos.x - victimZone.x, killerPos.z - victimZone.z);
          if (nearDist <= radius * 2.2) zoneHit = { name: victimZone.name, dist: Math.round(nearDist), x: victimZone.x, z: victimZone.z };
        }
        if (zoneHit) {
          const key = String(k.Killer || killerName);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push({ k, killerZone, victimZone, zoneHit });
        }
      }
      let handled = 0;
      for (const [killerKey, hits] of groups) {
        if (handled >= 3) break;
        handled++;
        const { name: szName, id: szId } = resolveTarget({ target: killerKey }, newKills);
        if (!szId) {
          console.error(`[Watchdog] ${guild.name}: savezone killer "${killerKey}" - no numeric Roblox ID resolved; alert skipped.`);
          continue;
        }
        savezoneKillerIds.add(szId);
        const dup = await WatchdogAlert.findOne({
          guildId: guild.id, targetRobloxId: szId, status: 'pending',
          createdAt: { $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) }
        }).catch(() => null);
        if (dup) {
          console.log(`[Watchdog] ${guild.name}: ${szName} (${szId}) savezone kill already has a pending alert - not duplicating.`);
          continue;
        }
        const repeatWindowCount = await WatchdogAlert.countDocuments({
          guildId: guild.id, targetRobloxId: szId,
          createdAt: { $gte: new Date(Date.now() - 7 * 86400000) }
        }).catch(() => 0);
        const suggestedPunishment = repeatWindowCount >= 2 ? 'Ban' : 'Kick';
        const zoneNames = [...new Set(hits.map((h) => h.zoneHit.name))].join(', ');
        const killsText = hits.map((h) => `${String(h.k.Killer).replace(/:\d+$/, '')} killed ${String(h.k.Killed).replace(/:\d+$/, '')} - ${h.zoneHit.name}${killLocSuffix(h.k) ? ` ${killLocSuffix(h.k)}` : ''}`).join('\n');
        const killerInZone = hits.some((h) => h.killerZone);
        const reason = `Kill(s) in a savezone (${zoneNames}). Locations joined from live player positions at detection time. Killing at spawns/stations is punished harder than normal RDM.`;
        let szAlert;
        try {
          szAlert = await WatchdogAlert.create({
            guildId: guild.id,
            targetUsername: szName,
            targetRobloxId: szId,
            alertType: 'Savezone Kill',
            aiReason: reason,
            recentKills: hits.slice(-5).map((h) => `${h.k.Killer} killed ${h.k.Killed}${killLocSuffix(h.k) ? ` ${killLocSuffix(h.k)}` : ''}`),
            suggestedPunishment,
            repeatWindowCount
          });
        } catch (err) {
          console.error(`[Watchdog] ${guild.name}: failed to create savezone alert for ${szName} (${szId}):`, err.message);
          continue;
        }
        // Auto-kick: only when the killer themselves are inside the zone
        // (strongest evidence they were killing there). Toggleable in
        // Administration → Watchdog; WATCHDOG_SAVEZONE_KICK=off kills it.
        let kickNote = '';
        if (killerInZone && wdSettings?.savezoneKick !== false) {
          try {
            await erlc.sendCommand(guild.id, `:kick ${szName}`);
            // Log the auto-kick in the punishment system (record +
            // universal log embed) like staff-approved kicks - without
            // re-running the in-game command.
            await erlcPunishments.createPunishment(client, guild, {
              type: 'kick', targetRaw: szName,
              reason: `Watchdog (Savezone Kill): ${reason}`,
              loggedByUsername: 'Watchdog', loggedById: null,
              executeInGameAction: false,
            }).catch((logErr) => console.error('[Watchdog] auto-kick punishment log failed:', logErr.message));
            kickNote = `**Auto-kicked** in-game (\`:kick ${szName}\`) - killer located inside the savezone.`;
            console.log(`[Watchdog] ${guild.name}: auto-kicked ${szName} (${szId}) for savezone kill(s) at ${zoneNames}.`);
          } catch (err) {
            kickNote = `Auto-kick failed (${err.message}) - kick them manually.`;
            console.error(`[Watchdog] ${guild.name}: auto-kick for ${szName} failed:`, err.message);
          }
        } else if (killerInZone) {
          kickNote = `Auto-kick is off in the watchdog settings - suggested punishment: **${suggestedPunishment}**.`;
        } else {
          kickNote = `Victim was inside the zone and the killer nearby when checked - no auto-kick; suggested punishment: **${suggestedPunishment}**.`;
        }
        console.log(`[Watchdog] ${guild.name}: savezone alert for ${szName} (${szId}) - ${reason} ${kickNote}`);
        await postSavezoneAlert(client, guild, szAlert, { killsText, kickNote, repeatWindowCount, suggestedPunishment }).catch((err) => {
          console.error(`[Watchdog] ${guild.name}: savezone alert post failed:`, err.message);
        });
      }
    } catch (err) {
      logThrottled(`savezone-${guild.id}`, `[Watchdog] ${guild.name}: savezone check failed: ${err.message}`);
    }
  }

  // Deterministic heuristic (works even without a Groq key, and catches
  // repeats the AI might rationalize away): same killer >=2x in 10 min.
  const wdWindowMs = (wdSettings?.heuristicWindowMinutes || DEFAULT_WATCHDOG_SETTINGS.heuristicWindowMinutes) * 60e3;
  const counts = new Map();
  let anyParsableTimestamp = false;
  for (const k of killLogs) {
    const t = Date.parse(k.Timestamp);
    if (!Number.isNaN(t)) {
      anyParsableTimestamp = true;
      if (Date.now() - t <= wdWindowMs) {
        const id = String(k.Killer || '?');
        counts.set(id, (counts.get(id) || 0) + 1);
      }
    }
  }
  if (!anyParsableTimestamp) {
    // ER:LC timestamps in an unexpected format - fall back to counting
    // this poll's new kills (roughly the last minute of activity).
    for (const k of newKills) {
      const id = String(k.Killer || '?');
      counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  const topEntry = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const wdMinKills = wdSettings?.heuristicMinKills || DEFAULT_WATCHDOG_SETTINGS.heuristicMinKills;
  const wdMassKills = wdSettings?.massMinKills || DEFAULT_WATCHDOG_SETTINGS.massMinKills;
  const heuristicFlag = topEntry[1] >= wdMinKills && topEntry[0]
    ? { target: topEntry[0], type: topEntry[1] >= wdMassKills ? 'Mass RDM' : 'RDM', reason: `${topEntry[1]} kills by the same player in the last ${Math.round(wdWindowMs / 60000)} minutes (heuristic detection).` }
    : null;

  const aiResult = wdSettings?.aiKills === false ? null : await analyzeKillsWithAI(newKills).catch(() => null);
  const verdict = aiResult || heuristicFlag;
  if (!verdict) return; // lone kill with no pattern = normal gameplay
  const flagged = verdict;

  const { name: targetName, id: targetId } = resolveTarget(flagged, newKills);
  if (!targetId) {
    console.error(`[Watchdog] ${guild.name}: flagged "${flagged.target}" but no numeric Roblox ID could be resolved - alert skipped. Raw verdict:`, flagged);
    return;
  }
  if (savezoneKillerIds.has(targetId)) {
    console.log(`[Watchdog] ${guild.name}: ${targetName} (${targetId}) already handled as a savezone kill this poll - skipping the generic alert.`);
    return;
  }

  // Don't spam a fresh alert for the same player on every poll.
  const recentDuplicate = await WatchdogAlert.findOne({
    guildId: guild.id,
    targetRobloxId: targetId,
    status: 'pending',
    createdAt: { $gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) }
  }).catch(() => null);
  if (recentDuplicate) {
    console.log(`[Watchdog] ${guild.name}: ${targetName} (${targetId}) already has a pending alert - not duplicating.`);
    return;
  }

  // Repeat-offender escalation: prior alerts for this player in the last
  // 7 days drive a suggested punishment ladder - 1st alert → Warn,
  // 2nd → Kick, 3rd+ → Ban. Stored on the alert (dashboard + dossier
  // read the same fields) and shown on the card.
  const repeatWindowCount = await WatchdogAlert.countDocuments({
    guildId: guild.id,
    targetRobloxId: targetId,
    createdAt: { $gte: new Date(Date.now() - 7 * 86400000) }
  }).catch(() => 0);
  const suggestedPunishment = repeatWindowCount >= 2 ? 'Ban' : repeatWindowCount === 1 ? 'Kick' : 'Warn';

  let alert;
  try {
    alert = await WatchdogAlert.create({
      guildId: guild.id,
      targetUsername: targetName,
      targetRobloxId: targetId,
      alertType: String(flagged.type || 'RDM'),
      aiReason: String(flagged.reason || 'Flagged by Watchdog AI from recent kill logs.'),
      recentKills: newKills.slice(-5).map((k) => `${k.Killer} killed ${k.Killed}${k._loc ? ` @ ${posLabel(k._victimPos || k._killerPos)}` : ''}`),
      suggestedPunishment,
      repeatWindowCount
    });
  } catch (err) {
    console.error(`[Watchdog] ${guild.name}: failed to create alert for ${targetName} (${targetId}):`, err.message);
    return;
  }

  console.log(`[Watchdog] ${guild.name}: alert created for ${targetName} (${targetId}) - ${flagged.type || 'RDM'}: ${flagged.reason || ''}`);

  // Offender headshot thumbnail beside the header (Section accessory),
  // fetched server-side from Roblox; falls back to a text-only header.
  const avatarUrl = await robloxHeadshotUrl(targetId).catch(() => null);
  const headerSection = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<:hazard:1516053028258451456> **Watchdog Alert - ${flagged.type}**\n` +
      `**Target:** [${targetName}](https://www.roblox.com/users/${targetId}/profile) (\`${targetId}\`)\n` +
      `> ${flagged.reason}\n` +
      (repeatWindowCount > 0
        ? `> **Repeat offender:** alert #${repeatWindowCount + 1} in 7 days - suggested punishment: **${suggestedPunishment}**`
        : `> **Suggested punishment:** ${suggestedPunishment}`)
    ));
  if (avatarUrl) headerSection.setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl));

  const killsText = newKills.slice(-5)
    .map((k) => `${String(k.Killer).replace(/:\d+$/, '')} killed ${String(k.Killed).replace(/:\d+$/, '')}${k._victimPos || k._killerPos ? ` @ ${posLabel(k._victimPos || k._killerPos)}` : ''}`)
    .join('\n');

  const container = new ContainerBuilder();
  if (typeof container.setAccentColor === 'function') container.setAccentColor(0xe11d48);
  container
    .addSectionComponents(headerSection)
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Recent kills**\n\`\`\`\n${killsText}\n\`\`\``));


  // CC the on-duty role in the alert. The role id comes from the same
  // source shifts use (utils/shifts ON_DUTY_ROLE_ID).
  let onDutyRoleId = null;
  try { onDutyRoleId = require('./shifts').ON_DUTY_ROLE_ID; } catch { /* ignore */ }
  if (!onDutyRoleId && process.env.ON_DUTY_ROLE_ID) onDutyRoleId = process.env.ON_DUTY_ROLE_ID;
  if (onDutyRoleId && !guild.roles.cache.has(onDutyRoleId)) onDutyRoleId = null;
  if (onDutyRoleId) {
    container
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# CC: <@&${onDutyRoleId}>`));
  }

  container.addActionRowComponents(...alertActionRows(guild, alert._id));

  const legacyEmbed = new EmbedBuilder()
    .setTitle(`Watchdog Alert - ${flagged.type}`.slice(0, 256))
    .setColor(0xe11d48)
    .setDescription((`**Target:** [${targetName}](https://www.roblox.com/users/${targetId}/profile) (\`${targetId}\`)\n> ${flagged.reason}\n` + (repeatWindowCount > 0
      ? `**Repeat offender:** alert #${repeatWindowCount + 1} in 7 days - suggested punishment: **${suggestedPunishment}**`
      : `**Suggested punishment:** ${suggestedPunishment}`)).slice(0, 4000))
    .addFields({ name: 'Recent kills', value: `\`\`\`\n${killsText.slice(0, 900)}\n\`\`\``.slice(0, 1024) });
  if (avatarUrl) legacyEmbed.setThumbnail(avatarUrl);
  const delivered = await deliverWatchdogMessage(client, guild, container, { embeds: [legacyEmbed], components: alertActionRows(guild, alert._id), allowedMentions: { parse: [] } });
  const msg = delivered?.msg || null;
  const channel = delivered?.channel || null;
  if (msg) {
    alert.messageId = msg.id;
    await alert.save().catch(() => null);
  }
  if (msg) await pingOnDutyRole(channel, guild);
  // Escalation follow-up: third alert for the same player inside 7 days
  // gets its own message so repeat offenders stand out from one-offs.
  if (msg && repeatWindowCount >= 2) {
    const esc = `**Repeat-offender escalation:** ${targetName} just triggered alert #${repeatWindowCount + 1} in 7 days (${suggestedPunishment} suggested). Staff review needed - check the alert above.`;
    await channel.send({ content: onDutyRoleId ? `${esc}\n<@&${onDutyRoleId}>` : esc, allowedMentions: onDutyRoleId ? { parse: ['roles'] } : { parse: [] } }).catch(() => null);
  }
}

let tickRunning = false;

async function processWatchdog(client) {
  if (tickRunning) return;
  tickRunning = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      await processGuild(client, guild).catch(err => {
        console.error(`[Watchdog] Error processing guild ${guild?.id}:`, err);
      });
    }
  } finally {
    tickRunning = false;
  }
}

function startWatchdog(client) {
  console.log(`[Watchdog] AI Detection loop started (polling every ${Math.round(POLL_MS / 1000)}s by default - tunable in Administration → Watchdog; all guilds with an ER:LC key).`);
  if (!process.env.GROQ_API_KEY) {
    console.warn('[Watchdog] GROQ_API_KEY is not set on the bot host - AI analysis disabled; heuristic detection (repeat kills) still active. Set GROQ_API_KEY in the bot env to enable AI RDM/VDM analysis.');
  }
  console.log(`[Watchdog] Avatar scan ${process.env.WATCHDOG_AVATAR_SCAN === 'off' ? 'DISABLED (WATCHDOG_AVATAR_SCAN=off)' : 'armed'} - blocklist: ${process.env.WATCHDOG_AVATAR_BLOCKLIST ? 'env override' : 'built-in defaults'} (${avatarBlocklistTerms().length} terms); vision check ${process.env.GROQ_API_KEY && process.env.WATCHDOG_AVATAR_VISION !== 'off' ? 'on' : 'off (set GROQ_API_KEY to enable)'}; name scan ${process.env.WATCHDOG_NAME_SCAN === 'off' ? 'off' : 'on'}.`);
  console.log(`[Watchdog] Savezone protection ${process.env.WATCHDOG_SAVEZONE === 'off' ? 'DISABLED (WATCHDOG_SAVEZONE=off)' : 'armed'} - ${SAVEZONES.length} zones (spawns, PD/FD/DOT/Sheriff stations, jail, hospital); auto-kick ${process.env.WATCHDOG_SAVEZONE_KICK === 'off' ? 'off (WATCHDOG_SAVEZONE_KICK=off)' : 'on for killers caught inside a zone'} (tunable in Administration → Watchdog).`);
  // Dynamic cadence: first tick shortly after startup to seed seen-kills,
  // then re-read the panel pollSeconds before every wait so tuning
  // changes apply without a restart.
  const scheduleNext = async () => {
    let ms = POLL_MS;
    try {
      const gid = process.env.GUILD_ID || client.guilds.cache.first()?.id;
      if (gid) { const s = await loadWatchdogSettings(gid).catch(() => null); if (s?.pollSeconds) ms = Math.min(300000, Math.max(10000, s.pollSeconds * 1000)); }
    } catch { /* default cadence */ }
    // Re-arm BEFORE processing: if a tick ever hangs (slow ER:LC/Groq
    // call), the cadence survives - tickRunning makes overlapping
    // ticks no-ops until the hung one settles (all fetches now have
    // hard timeouts, so it always settles).
    setTimeout(async () => { scheduleNext(); await processWatchdog(client).catch(() => null); }, ms);
  };
  setTimeout(async () => { scheduleNext(); await processWatchdog(client).catch(() => null); }, 5000);
}

module.exports = { startWatchdog, analyzeImageWithVision, analyzeAvatarWithVision, analyzeReportScreenshot, analyzeAppealScreenshot, buildEvidencePack, loadWatchdogSettings, resolveWatchdogChannel, postAvatarAlert, DEFAULT_WATCHDOG_SETTINGS };
