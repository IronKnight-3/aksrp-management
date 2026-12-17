// Mirrors bot activity into the dashboard's central Website Logs feed
// (WebLog collection, shown in Web Control and optionally forwarded to the
// Discord webhook). This is what makes Website Logs the one place for
// dashboard, CAD and bot activity instead of three separate trails.
//
// Writes go straight to the shared Mongo collection - no HTTP call to the
// API - so logging works even when the dashboard is down. Never throws:
// logging must not break the bot.
const mongoose = require('mongoose');

const WebLog = mongoose.models.WebLog || mongoose.model('WebLog', new mongoose.Schema({
  guildId: String, actorId: String, actorName: String, action: String,
  targetType: String, targetId: String, meta: Object, timestamp: Date,
}, { strict: false }));

const GUILD_ID = process.env.DISCORD_GUILD_ID || '1459609014475166024';

function short(value, max = 90) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '\u2026' : s;
}

// Turn a Components V2 container (what sendLog posts to Discord) into one
// readable line: all text displays joined, headings flattened, markup kept
// minimal. Custom emoji tags and mentions are left alone - they render fine.
function containerToText(container) {
  const parts = [];
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.data) return walk(node.data); // discord.js builder instance
    if (typeof node.content === 'string') parts.push(node.content);
    for (const child of node.components || []) walk(child);
    for (const child of node.items || []) walk(child);
    if (node.accessory) walk(node.accessory);
  };
  walk(container);
  // Discord heading markup (###, ##, -#) means nothing on the website - drop it.
  return short(parts.join(' \u00b7 ').replace(/(^|\s)-?#{1,3}\s/g, '$1'), 180);
}

async function writeWebLog({ actorId = null, actorName = null, action, targetType = null, targetId = null, meta = {} }) {
  try {
    if (mongoose.connection?.readyState !== 1) return null; // not connected yet - skip silently
    return await WebLog.create({
      guildId: GUILD_ID,
      actorId: actorId ? String(actorId) : null,
      actorName: actorName || null,
      action: action || 'bot.event',
      targetType: targetType || null,
      targetId: targetId ? String(targetId) : null,
      meta: meta || {},
      timestamp: new Date(),
    });
  } catch {
    return null;
  }
}

// Called from sendLog for every server-log entry the bot posts.
function logChannelSend({ guildId, channelKey, text }) {
  return writeWebLog({ action: `bot.log.${channelKey || 'unknown'}`, targetType: 'log_channel', targetId: channelKey || null, meta: { text, guildId } });
}

module.exports = { writeWebLog, logChannelSend, containerToText, WebLog, GUILD_ID };
