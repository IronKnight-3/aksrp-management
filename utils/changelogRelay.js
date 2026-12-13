const mongoose = require('mongoose');
const crypto = require('crypto');
const {
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder
} = require('discord.js');
const ChangelogEntry = require('../models/ChangelogEntry');
const BotControl = require('../models/BotControl');

// Web changelog → Discord relay. The dashboard API owns the
// changelogentries collection (Administration → Changelog); this
// poller (started from core/timers.js) posts each newly published
// entry to the Discord changelog channel as a ComponentsV2
// container, exactly once, and edits that message when the web
// entry is edited afterwards.
//
// Exactly-once mechanics:
//  - A watermark (BotControl.changelogRelayInitializedAt) is stamped
//    the first poll. Only entries whose publish event
//    (publishedAt || createdAt) is after it are relayed, so enabling
//    the relay never floods the channel with existing history.
//  - Each post is atomically claimed (claim id + timestamp) before
//    sending; a crashed send becomes retryable after the claim goes
//    stale, and a retry first searches recent channel messages for
//    the entry-ID marker in case the original send actually landed.
//  - Failures stamp discordRelayNextRetryAt (+60s) instead of
//    marking the entry relayed, so a missing channel/permission
//    error surfaces in the admin list and retries on its own.

const CHANGELOG_CHANNEL_ID = process.env.CHANGELOG_DISCORD_CHANNEL_ID || '1482025915923038289';
const CHANGELOG_URL = process.env.CHANGELOG_URL || 'https://aksrp-dashboard-frontend.vercel.app/changelog';
const CLAIM_STALE_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const MAX_POSTS_PER_POLL = 5;
const MAX_EDITS_PER_POLL = 10;

const TAG_META = {
  update: { label: 'Update', accent: 0xf43f5e },
  event: { label: 'Event', accent: 0x0ea5e9 },
  fix: { label: 'Fix', accent: 0x10b981 },
  announcement: { label: 'Announcement', accent: 0xf59e0b }
};

let running = false;
let lastChannelErrorLogAt = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function eventTime(entry) {
  const t = new Date(entry?.publishedAt || entry?.createdAt || 0).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function cleanTitle(title) {
  return String(title || 'Changelog update').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Changelog update';
}

function buildChangelogContainer(entry) {
  const tag = TAG_META[String(entry.tag || 'update').toLowerCase()] || TAG_META.update;
  const epoch = Math.floor(eventTime(entry) / 1000) || Math.floor(Date.now() / 1000);
  const header = `## ${cleanTitle(entry.title)}\n-# ${tag.label}${entry.pinned ? ' · Pinned' : ''} · <t:${epoch}:F> · <t:${epoch}:R>`;
  const footer = `-# Posted from the web changelog · Entry ID: \`${String(entry._id)}\``;
  const truncatedSuffix = '\n\n... continued on the web changelog.';
  // Keep the whole container comfortably under Discord's 4000-char
  // ComponentsV2 text budget (the web form allows 6000-char bodies).
  const bodyLimit = Math.max(200, 3900 - header.length - footer.length - truncatedSuffix.length - 2);
  const rawBody = String(entry.body || '').trim() || 'No details provided.';
  const body = rawBody.length > bodyLimit ? `${rawBody.slice(0, bodyLimit).trimEnd()}${truncatedSuffix}` : rawBody;

  const section = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
    .setButtonAccessory(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Web changelog')
        .setURL(CHANGELOG_URL)
    );

  return new ContainerBuilder()
    .setAccentColor(tag.accent)
    .addSectionComponents(section)
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));
}

async function ensureRelayWatermark(guildId) {
  const existing = await BotControl.findOne({ guildId }).select('changelogRelayInitializedAt').lean().catch(() => null);
  if (existing?.changelogRelayInitializedAt) return new Date(existing.changelogRelayInitializedAt);
  const now = new Date();
  await BotControl.updateOne(
    { guildId, $or: [{ changelogRelayInitializedAt: { $exists: false } }, { changelogRelayInitializedAt: null }] },
    { $set: { changelogRelayInitializedAt: now } },
    { upsert: true }
  ).catch(() => null);
  const stamped = await BotControl.findOne({ guildId }).select('changelogRelayInitializedAt').lean().catch(() => null);
  return stamped?.changelogRelayInitializedAt ? new Date(stamped.changelogRelayInitializedAt) : now;
}

async function resolveChannel(client, guildId, channelId = CHANGELOG_CHANNEL_ID) {
  const guild = await client.guilds.fetch(guildId).catch(() => client.guilds.cache.get(guildId) || null);
  let channel = guild ? await guild.channels.fetch(channelId).catch(() => null) : null;
  if (!channel) channel = await client.channels.fetch(channelId).catch(() => null);
  return channel && channel.isTextBased() && typeof channel.send === 'function' ? channel : null;
}

async function findRecentRelayMessage(channel, entryId) {
  try {
    const messages = await channel.messages.fetch({ limit: 25 });
    for (const msg of messages.values()) {
      const json = JSON.stringify((msg.components || []).map((c) => (typeof c.toJSON === 'function' ? c.toJSON() : c)));
      if (json.includes(String(entryId))) return msg;
    }
  } catch { /* best-effort dedupe check */ }
  return null;
}

function retryDue(entry, now) {
  return !entry.discordRelayNextRetryAt || new Date(entry.discordRelayNextRetryAt).getTime() <= now;
}

async function syncEditedEntries(client, channel, guildId) {
  const now = Date.now();
  const rows = await ChangelogEntry
    .find({ published: true, discordMessageId: { $exists: true, $ne: null } })
    .sort({ updatedAt: -1 })
    .limit(50)
    .lean()
    .catch(() => []);
  const due = (rows || []).filter((entry) => {
    const updatedMs = new Date(entry.updatedAt || 0).getTime();
    const syncedMs = entry.discordRelaySyncedAt ? new Date(entry.discordRelaySyncedAt).getTime() : 0;
    return updatedMs > syncedMs && retryDue(entry, now);
  }).slice(0, MAX_EDITS_PER_POLL);

  for (const entry of due) {
    const targetChannel = !entry.discordChannelId || entry.discordChannelId === channel.id
      ? channel
      : await resolveChannel(client, guildId, entry.discordChannelId).catch(() => null);
    const message = targetChannel ? await targetChannel.messages.fetch(entry.discordMessageId).catch(() => null) : null;
    if (!message) {
      await ChangelogEntry.updateOne({ _id: entry._id }, { $set: { discordRelaySyncedAt: entry.updatedAt || new Date(), discordRelayNextRetryAt: null, discordRelayError: 'Discord message not found when syncing a web edit (deleted?).' } }).catch(() => null);
      continue;
    }
    try {
      await message.edit({ components: [buildChangelogContainer(entry)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      await ChangelogEntry.updateOne({ _id: entry._id }, { $set: { discordRelaySyncedAt: entry.updatedAt || new Date(), discordRelayNextRetryAt: null, discordRelayError: null } }).catch(() => null);
    } catch (err) {
      await ChangelogEntry.updateOne({ _id: entry._id }, { $set: { discordRelayNextRetryAt: new Date(Date.now() + RETRY_MS), discordRelayError: String(err.message || err).slice(0, 300) } }).catch(() => null);
      console.error(`[ChangelogRelay] Failed to sync edit for entry ${entry._id}:`, err.message);
    }
  }
}

async function postNewEntries(channel, watermark) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS);
  const candidates = await ChangelogEntry
    .find({ published: true, $or: [{ discordRelayedAt: { $exists: false } }, { discordRelayedAt: null }] })
    .sort({ createdAt: 1 })
    .limit(100)
    .lean()
    .catch(() => []);
  const ready = (candidates || [])
    .filter((entry) => eventTime(entry) > watermark.getTime())
    .filter((entry) => retryDue(entry, now.getTime()))
    .filter((entry) => !entry.discordRelayClaimedAt || new Date(entry.discordRelayClaimedAt).getTime() < staleBefore.getTime())
    .sort((a, b) => eventTime(a) - eventTime(b))
    .slice(0, MAX_POSTS_PER_POLL);

  for (const entry of ready) {
    const claimId = `${process.pid}-${Date.now()}-${crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`;
    const claimed = await ChangelogEntry.findOneAndUpdate(
      {
        _id: entry._id,
        published: true,
        $and: [
          { $or: [{ discordRelayedAt: { $exists: false } }, { discordRelayedAt: null }] },
          { $or: [{ discordRelayClaimedAt: { $exists: false } }, { discordRelayClaimedAt: null }, { discordRelayClaimedAt: { $lt: staleBefore } }] },
          { $or: [{ discordRelayNextRetryAt: { $exists: false } }, { discordRelayNextRetryAt: null }, { discordRelayNextRetryAt: { $lte: now } }] }
        ]
      },
      { $set: { discordRelayClaimedAt: now, discordRelayClaimId: claimId } },
      { new: true }
    ).catch(() => null);
    if (!claimed) continue;

    const markRelayed = async (messageId, syncedAt) => {
      await ChangelogEntry.updateOne(
        { _id: claimed._id, discordRelayClaimId: claimId },
        { $set: {
          discordRelayedAt: new Date(),
          discordMessageId: messageId,
          discordChannelId: channel.id,
          discordRelaySyncedAt: syncedAt,
          discordRelayClaimedAt: null,
          discordRelayClaimId: null,
          discordRelayNextRetryAt: null,
          discordRelayError: null
        } }
      ).catch(() => null);
    };
    const markFailed = async (err) => {
      await ChangelogEntry.updateOne(
        { _id: claimed._id, discordRelayClaimId: claimId },
        { $set: {
          discordRelayClaimedAt: null,
          discordRelayClaimId: null,
          discordRelayNextRetryAt: new Date(Date.now() + RETRY_MS),
          discordRelayError: String(err?.message || err).slice(0, 300)
        } }
      ).catch(() => null);
    };

    try {
      // Retry after a possible crash-after-send: if a recent message
      // already carries this entry's ID marker, adopt it instead of
      // posting a duplicate. Leave it unsynced so the edit-sync pass
      // refreshes content on the next poll if the entry changed.
      if (entry.discordRelayClaimedAt) {
        const existing = await findRecentRelayMessage(channel, claimed._id);
        if (existing) {
          await markRelayed(existing.id, null);
          console.log(`[ChangelogRelay] Entry ${claimed._id} already in Discord as message ${existing.id} — adopted, not reposted.`);
          continue;
        }
      }
      const message = await channel.send({
        components: [buildChangelogContainer(claimed)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
      });
      await markRelayed(message.id, claimed.updatedAt || claimed.createdAt || new Date());
      console.log(`[ChangelogRelay] Posted "${cleanTitle(claimed.title)}" (${claimed._id}) as Discord message ${message.id}.`);
      await sleep(1000);
    } catch (err) {
      await markFailed(err);
      console.error(`[ChangelogRelay] Failed to post entry ${claimed._id} ("${cleanTitle(claimed.title)}") — will retry in ${RETRY_MS / 1000}s:`, err.message);
    }
  }
}

async function relayChangelogEntries(client) {
  if (running || !client) return;
  if (typeof client.isReady === 'function' && !client.isReady()) return;
  if (mongoose.connection.readyState !== 1) return;
  const guildId = process.env.GUILD_ID;
  if (!guildId) return;
  running = true;
  try {
    const watermark = await ensureRelayWatermark(guildId);
    const channel = await resolveChannel(client, guildId).catch(() => null);
    if (!channel) {
      if (Date.now() - lastChannelErrorLogAt > 10 * 60 * 1000) {
        lastChannelErrorLogAt = Date.now();
        console.error(`[ChangelogRelay] Changelog channel ${CHANGELOG_CHANNEL_ID} unavailable (missing or not text-based); will keep retrying.`);
      }
      return;
    }
    await syncEditedEntries(client, channel, guildId);
    await postNewEntries(channel, watermark);
  } catch (err) {
    console.error('[ChangelogRelay] Poll failed:', err.message);
  } finally {
    running = false;
  }
}

module.exports = {
  CHANGELOG_CHANNEL_ID,
  CHANGELOG_URL,
  buildChangelogContainer,
  ensureRelayWatermark,
  relayChangelogEntries
};
