const mongoose = require('mongoose');
const VcTranscript = require('../models/VcTranscript');

// Fire-and-forget writer for voice transcripts / VC chat. Never throws:
// a logging hiccup must never break dispatch or message handling.
async function logVcTranscript({ guildId, channelId, channelName, userId, kind, text }) {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const clean = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 2000);
    if (!clean || !guildId) return;
    await VcTranscript.create({
      guildId: String(guildId),
      channelId: channelId ? String(channelId) : null,
      channelName: String(channelName || '').slice(0, 100),
      userId: userId ? String(userId) : null,
      kind: kind === 'voicechat' ? 'voicechat' : 'speech',
      text: clean,
    }).catch(() => null);
  } catch { /* logging is best-effort */ }
}

module.exports = { logVcTranscript, VcTranscript };
