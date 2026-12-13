const mongoose = require('mongoose');
const { ContainerBuilder, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder } = require('discord.js');

// Handbook change posts. The dashboard API writes a HandbookChangePost
// row (with a human-readable summary computed at save time) whenever a
// handbook is created/edited/deleted; the bot relays it to the staff
// changelog channel, oldest first, up to 3 per poll. No accent color —
// changelog posts intentionally render plain.
const STAFF_CHANGELOG_CHANNEL_ID = process.env.STAFF_CHANGELOG_DISCORD_CHANNEL_ID || '1459609024507940973';

// Same fallback as the changelog relay: if the configured ID doesn't
// resolve, find the guild's staff changelog channel by name.
async function resolveStaffChannel(client) {
  const byId = await client.channels.fetch(STAFF_CHANGELOG_CHANNEL_ID).catch(() => null);
  if (byId?.isTextBased?.() && typeof byId.send === 'function') return byId;
  const guildId = process.env.GUILD_ID;
  if (!guildId) return null;
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return null;
  await guild.channels.fetch().catch(() => null);
  const hits = guild.channels.cache
    .filter((c) => { const n = String(c.name || '').toLowerCase(); return c.isTextBased() && typeof c.send === 'function' && n.includes('staff') && (n.includes('changelog') || n.includes('change-log') || n.includes('change_log') || n.includes('announcement')); })
    .sort((a, b) => ((a.position ?? 0) - (b.position ?? 0)) || (a.id < b.id ? -1 : 1));
  const found = hits.first() || null;
  if (found) console.log(`[HandbookRelay] Staff changelog channel ID ${STAFF_CHANGELOG_CHANNEL_ID} did not resolve — using #${found.name} (${found.id}) found by name.`);
  return found;
}
const HandbookChangePost = mongoose.models.HandbookChangePost
  || mongoose.model('HandbookChangePost', new mongoose.Schema({}, { strict: false }));

let running = false;

function postContainer(post, editorName) {
  const lines = [
    `# Handbook update`,
    ``,
    `**${String(post.title || 'Handbook').slice(0, 200)}**${post.area ? ` · ${String(post.area)}` : ''}`,
    `Edited by \`${editorName}\``,
    ``,
    ...(Array.isArray(post.lines) ? post.lines.slice(0, 12) : []),
  ];
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n').slice(0, 4000)))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# Posted automatically from the handbook editor <t:${Math.floor(new Date(post.createdAt || Date.now()).getTime() / 1000)}:R>`
    ));
}

async function relayHandbookPosts(client) {
  if (running || mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    const channel = await resolveStaffChannel(client).catch(() => null);
    if (!channel) return;
    const pending = await HandbookChangePost.find({ guildId: process.env.GUILD_ID || undefined, posted: { $ne: true } })
      .sort({ createdAt: 1 }).limit(3).lean().catch(() => []); // guildId undefined matches missing-field docs too
    const rows = (pending || []).filter((p) => !process.env.GUILD_ID || !p.guildId || String(p.guildId) === String(process.env.GUILD_ID));
    for (const post of rows) {
      try {
        const editor = post.editorId ? await client.users.fetch(String(post.editorId)).catch(() => null) : null;
        const editorName = editor?.username || String(post.editorId || 'unknown');
        const msg = await channel.send({
          components: [postContainer(post, editorName)],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] },
        });
        await HandbookChangePost.updateOne(
          { _id: post._id },
          { $set: { posted: true, postedAt: new Date(), messageId: msg?.id || null } }
        ).catch(() => null);
      } catch (err) {
        const attempts = (Number(post.attempts) || 0) + 1;
        console.error(`[HandbookRelay] post ${post._id} failed (attempt ${attempts}): ${err.message}`);
        // Give up after 5 attempts so one bad row can't block the queue.
        await HandbookChangePost.updateOne(
          { _id: post._id },
          attempts >= 5
            ? { $set: { posted: true, dead: true, lastError: String(err.message).slice(0, 300) } }
            : { $set: { attempts } }
        ).catch(() => null);
      }
    }
  } finally {
    running = false;
  }
}

module.exports = { relayHandbookPosts };
