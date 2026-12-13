const { ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('discord.js');
const Appeal = require('../models/Appeal');
const watchdog = require('./watchdog');

// Appeal screenshot vision sweep. Appeals are filed on the dashboard
// (API creates the doc + posts the staff log card); this bot-side sweep
// finds pending appeals whose evidence includes an image and which have
// not been vision-checked yet, runs the shared Groq vision helper, and
// saves visionNote/visionFlagged on the doc. When the screenshot
// UNDERMINES the appeal, a short follow-up is posted in the appeal log
// channel so reviewers see it next to the original card. Best-effort:
// without GROQ_API_KEY nothing is marked, so checks happen automatically
// once a key is configured.
const IMAGE_RE = /\.(png|jpe?g|webp|gif)(\?|$)/i;
let running = false;

function firstImageUrl(doc) {
  const urls = Array.isArray(doc.evidenceUrls) ? doc.evidenceUrls : [];
  for (const u of urls) {
    const s = String(u || '');
    if (/^https?:\/\//i.test(s) && IMAGE_RE.test(s)) return s;
  }
  return null;
}

async function scanPendingAppealVision(client) {
  if (running || !process.env.GROQ_API_KEY) return;
  if (!client?.guilds) return;
  running = true;
  try {
    const pending = await Appeal.find({ status: 'pending', visionNote: { $exists: false } })
      .sort({ createdAt: 1 }).limit(20).lean().catch(() => []);
    let checked = 0;
    for (const doc of pending || []) {
      if (checked >= 3) break; // vision calls are slow; spread across ticks
      const img = firstImageUrl(doc);
      if (!img) continue;
      const result = await watchdog.analyzeAppealScreenshot(img, String(doc.type || 'appeal')).catch(() => null);
      if (!result) continue;
      checked++;
      await Appeal.updateOne(
        { _id: doc._id },
        { $set: { visionNote: result.note, visionFlagged: result.flagged, visionCheckedAt: new Date() } }
      ).catch(() => null);
      console.log(`[AppealVision] appeal ${doc._id}: ${result.flagged ? 'UNDERMINES' : 'supports'} - ${result.note}`);
      if (result.flagged && doc.logChannelId) {
        try {
          const channel = await client.channels.fetch(String(doc.logChannelId)).catch(() => null);
          if (channel?.isTextBased?.()) {
            const container = new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `<:hazard:1516053028258451456> **AI vision check on appeal \`${doc._id}\`**\n${result.note}\n-# Automated note for reviewers - the screenshot is attached to the appeal above.`
              )
            );
            await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
          }
        } catch { /* follow-up is best-effort */ }
      }
    }
  } finally {
    running = false;
  }
}

module.exports = { scanPendingAppealVision };
