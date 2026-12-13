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

// Web changelog → Discord relay. The dashboard API owns the
// changelogentries collection (Administration → Changelog); this
// poller (started from core/timers.js) posts each newly published
// entry to the Discord changelog channel as a ComponentsV2
// container, exactly once, and edits that message when the web
// entry is edited afterwards. Entries marked audience:'staff' (the
// Staff Changelog in the same admin tab) go to the staff changelog
// channel instead and never appear on the public web changelog.
//
// Exactly-once mechanics:
//  - Published-but-unposted entries post oldest-first, a few per
//    poll, so anything published before the relay existed (or while
//    it was down) still lands in Discord instead of being skipped.
//  - Each post is atomically claimed (claim id + timestamp) before
//    sending; a crashed send becomes retryable after the claim goes
//    stale, and a retry first searches recent channel messages for
//    the entry-ID marker in case the original send actually landed.
//  - Failures stamp discordRelayNextRetryAt (+60s) instead of
//    marking the entry relayed, so a missing channel/permission
//    error surfaces in the admin list and retries on its own.

const CHANGELOG_CHANNEL_ID = process.env.CHANGELOG_DISCORD_CHANNEL_ID || '1482025915923038289';
const STAFF_CHANGELOG_CHANNEL_ID = process.env.STAFF_CHANGELOG_DISCORD_CHANNEL_ID || '1459609024507940973';
function audienceClass(entry) { return entry?.audience === 'staff' ? 'staff' : 'public'; }
const CHANGELOG_URL = process.env.CHANGELOG_URL || 'https://aksrp-dashboard-frontend.vercel.app/changelog';
const CLAIM_STALE_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const MAX_POSTS_PER_POLL = 5;
const MAX_EDITS_PER_POLL = 10;

const TAG_META = {
  update: { label: 'Update' },
  event: { label: 'Event' },
  fix: { label: 'Fix' },
  announcement: { label: 'Announcement' }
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
  const staff = audienceClass(entry) === 'staff';
  const header = `## ${cleanTitle(entry.title)}\n-# ${tag.label}${entry.pinned ? ' · Pinned' : ''} · <t:${epoch}:F> · <t:${epoch}:R>`;
  const footer = staff
    ? `-# Posted from the staff changelog · Entry ID: \`${String(entry._id)}\``
    : `-# Posted from the web changelog · Entry ID: \`${String(entry._id)}\``;
  const truncatedSuffix = '\n\n... continued on the web changelog.';
  // Keep the whole container comfortably under Discord's 4000-char
  // ComponentsV2 text budget (the web form allows 6000-char bodies).
  const bodyLimit = Math.max(200, 3900 - header.length - footer.length - truncatedSuffix.length - 2);
  const rawBody = String(entry.body || '').trim() || 'No details provided.';
  const body = rawBody.length > bodyLimit ? `${rawBody.slice(0, bodyLimit).trimEnd()}${truncatedSuffix}` : rawBody;

  const container = new ContainerBuilder();
  if (staff) {
    // Staff entries are internal (no public-page button) — and a
    // Section REQUIRES an accessory component, so a bare section
    // 400s on send ("Received one or more errors"). Plain text
    // display for the staff header instead.
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(header));
  } else {
    container.addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(header))
        .setButtonAccessory(
          new ButtonBuilder()
            .setStyle(ButtonStyle.Link)
            .setLabel('Web changelog')
            .setURL(CHANGELOG_URL)
        )
    );
  }

  return container
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(footer));
}

async function resolveChannel(client, guildId, channelId = CHANGELOG_CHANNEL_ID) {
  const guild = await client.guilds.fetch(guildId).catch(() => client.guilds.cache.get(guildId) || null);
  let channel = guild ? await guild.channels.fetch(channelId).catch(() => null) : null;
  if (!channel) channel = await client.channels.fetch(channelId).catch(() => null);
  return channel && channel.isTextBased() && typeof channel.send === 'function' ? channel : null;
}

// Fallback when the configured channel ID doesn't resolve (wrong ID,
// channel recreated, ...): find the guild's text channel by name
// predicate. Only channels the bot can actually see/send to qualify.
async function resolveChannelByName(client, guildId, predicate) {
  const guild = client.guilds.cache.get(guildId) || await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return null;
  await guild.channels.fetch().catch(() => null);
  try { await guild.channels.fetchActiveThreads?.().catch(() => null); } catch { /* older discord.js */ }
  const hits = guild.channels.cache
    .filter((c) => c.isTextBased() && typeof c.send === 'function' && predicate(String(c.name || '').toLowerCase()))
    .sort((a, b) => ((a.position ?? 0) - (b.position ?? 0)) || (a.id < b.id ? -1 : 1));
  return hits.first() || null;
}

const isStaffChangelogName = (n) => n.includes('staff') && (n.includes('changelog') || n.includes('change-log') || n.includes('change_log'));
// The actual channel is named "Staff Announcements" — accept that too
// (second tier, after the changelog-named match above).
const isStaffAnnouncementName = (n) => n.includes('staff') && n.includes('announcement');
const isPublicChangelogName = (n) => n.includes('changelog') && !n.includes('staff');

// When an audience's channel can't be resolved at all, stamp the
// pending entries so the dashboard shows "Discord failed" instead of
// the entry silently never posting.
async function stampAudienceError(audience, message) {
  const audienceFilter = audience === 'staff' ? { audience: 'staff' } : { audience: { $ne: 'staff' } };
  await ChangelogEntry.updateMany(
    {
      published: true,
      ...audienceFilter,
      $or: [{ discordRelayedAt: { $exists: false } }, { discordRelayedAt: null }],
      discordRelayError: { $ne: message }
    },
    { $set: { discordRelayError: message } }
  ).catch(() => null);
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

// discord.js DiscordAPIError messages are often uselessly generic
// ("Received one or more errors") — append the code + first leaf
// validation error (e.g. components.0.components: accessory required)
// so the stamped dashboard error says what actually failed.
function discordErrorDetail(err) {
  const base = String(err?.message || err || 'Unknown error');
  const code = err?.code ? ` [${err.code}]` : '';
  let leaf = '';
  try {
    const raw = err?.rawError;
    const walk = (o, path) => {
      if (!o || typeof o !== 'object') return null;
      if (Array.isArray(o._errors) && o._errors.length) return `${path}: ${o._errors[0].message || ''}`;
      for (const k of Object.keys(o)) { const hit = walk(o[k], path ? `${path}.${k}` : k); if (hit) return hit; }
      return null;
    };
    leaf = walk(raw?.errors || raw, '') || '';
  } catch { /* ignore */ }
  return `${base}${code}${leaf ? ` — ${leaf}` : ''}`.slice(0, 300);
}

function retryDue(entry, now) {
  return !entry.discordRelayNextRetryAt || new Date(entry.discordRelayNextRetryAt).getTime() <= now;
}

async function syncEditedEntries(client, channels, guildId) {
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
    const audienceChannel = channels[audienceClass(entry)] || null;
    const targetChannel = !entry.discordChannelId
      ? audienceChannel
      : (channels.public?.id === entry.discordChannelId ? channels.public : channels.staff?.id === entry.discordChannelId ? channels.staff : await resolveChannel(client, guildId, entry.discordChannelId).catch(() => null));
    const message = targetChannel ? await targetChannel.messages.fetch(entry.discordMessageId).catch(() => null) : null;
    if (!message) {
      await ChangelogEntry.updateOne({ _id: entry._id }, { $set: { discordRelaySyncedAt: entry.updatedAt || new Date(), discordRelayNextRetryAt: null, discordRelayError: 'Discord message not found when syncing a web edit (deleted?).' } }).catch(() => null);
      continue;
    }
    try {
      await message.edit({ components: [buildChangelogContainer(entry)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      await ChangelogEntry.updateOne({ _id: entry._id }, { $set: { discordRelaySyncedAt: entry.updatedAt || new Date(), discordRelayNextRetryAt: null, discordRelayError: null } }).catch(() => null);
    } catch (err) {
      await ChangelogEntry.updateOne({ _id: entry._id }, { $set: { discordRelayNextRetryAt: new Date(Date.now() + RETRY_MS), discordRelayError: discordErrorDetail(err) } }).catch(() => null);
      console.error(`[ChangelogRelay] Failed to sync edit for entry ${entry._id}:`, discordErrorDetail(err));
    }
  }
}

async function postNewEntries(channel, audience) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS);
  const audienceFilter = audience === 'staff' ? { audience: 'staff' } : { audience: { $ne: 'staff' } };
  const candidates = await ChangelogEntry
    .find({ published: true, ...audienceFilter, $or: [{ discordRelayedAt: { $exists: false } }, { discordRelayedAt: null }] })
    .sort({ createdAt: 1 })
    .limit(100)
    .lean()
    .catch(() => []);
  const ready = (candidates || [])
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
          discordRelayError: discordErrorDetail(err)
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
      console.error(`[ChangelogRelay] Failed to post entry ${claimed._id} ("${cleanTitle(claimed.title)}") — will retry in ${RETRY_MS / 1000}s:`, discordErrorDetail(err));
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
    let [publicChannel, staffChannel] = await Promise.all([
      resolveChannel(client, guildId, CHANGELOG_CHANNEL_ID).catch(() => null),
      resolveChannel(client, guildId, STAFF_CHANGELOG_CHANNEL_ID).catch(() => null),
    ]);
    if (!publicChannel) {
      publicChannel = await resolveChannelByName(client, guildId, isPublicChangelogName).catch(() => null);
      if (publicChannel) console.log(`[ChangelogRelay] Public changelog channel ID ${CHANGELOG_CHANNEL_ID} did not resolve — using #${publicChannel.name} (${publicChannel.id}) found by name.`);
    }
    if (!staffChannel) {
      staffChannel = await resolveChannelByName(client, guildId, isStaffChangelogName).catch(() => null);
      if (staffChannel) console.log(`[ChangelogRelay] Staff changelog channel ID ${STAFF_CHANGELOG_CHANNEL_ID} did not resolve — using #${staffChannel.name} (${staffChannel.id}) found by name.`);
    }
    if (!staffChannel) {
      staffChannel = await resolveChannelByName(client, guildId, isStaffAnnouncementName).catch(() => null);
      if (staffChannel) console.log(`[ChangelogRelay] Staff changelog channel ID ${STAFF_CHANGELOG_CHANNEL_ID} did not resolve — using #${staffChannel.name} (${staffChannel.id}) found by name (staff announcements).`);
    }
    if (!publicChannel) await stampAudienceError('public', `Discord changelog channel not found (ID ${CHANGELOG_CHANNEL_ID} and no #changelog channel by name).`);
    if (!staffChannel) await stampAudienceError('staff', `Staff changelog channel not found (ID ${STAFF_CHANGELOG_CHANNEL_ID} and no #staff-changelog/#staff-announcements channel by name).`);
    const channels = { public: publicChannel, staff: staffChannel };
    if (!publicChannel && !staffChannel) {
      if (Date.now() - lastChannelErrorLogAt > 10 * 60 * 1000) {
        lastChannelErrorLogAt = Date.now();
        console.error(`[ChangelogRelay] Changelog channels unavailable (public ${CHANGELOG_CHANNEL_ID}, staff ${STAFF_CHANGELOG_CHANNEL_ID}); will keep retrying.`);
      }
      return;
    }
    if (!publicChannel || !staffChannel) {
      if (Date.now() - lastChannelErrorLogAt > 10 * 60 * 1000) {
        lastChannelErrorLogAt = Date.now();
        console.error(`[ChangelogRelay] ${!publicChannel ? `Public changelog channel ${CHANGELOG_CHANNEL_ID}` : `Staff changelog channel ${STAFF_CHANGELOG_CHANNEL_ID}`} unavailable (missing or not text-based); that audience will retry next poll.`);
        if (!staffChannel) {
          const guild = client.guilds.cache.get(guildId);
          const visible = guild ? guild.channels.cache.filter((c) => c.isTextBased()).map((c) => `#${c.name} (${c.id})`).filter((n) => /staff|changelog|announcement/i.test(n)) : [];
          console.error(`[ChangelogRelay] Text channels matching /staff|changelog|announcement/ visible to the bot: ${visible.join(', ') || '(none)'}.`);
        }
      }
    }
    await syncEditedEntries(client, channels, guildId);
    if (publicChannel) await postNewEntries(publicChannel, 'public');
    if (staffChannel) await postNewEntries(staffChannel, 'staff');
  } catch (err) {
    console.error('[ChangelogRelay] Poll failed:', err.message);
  } finally {
    running = false;
  }
}

module.exports = {
  CHANGELOG_CHANNEL_ID,
  STAFF_CHANGELOG_CHANNEL_ID,
  CHANGELOG_URL,
  buildChangelogContainer,
  relayChangelogEntries
};
