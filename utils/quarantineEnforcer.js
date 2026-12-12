const { PermissionFlagsBits } = require('discord.js');
const QUARANTINE_ROLE_ID = '1459609014899052715';

// Keeps the fixed quarantine role ID supplied by the server owner — shared
// with utils/quarantine.js and utils/automod.js's
// quarantine logic) permission-less across every channel in the guild —
// can't view, can't send, can't join voice, can't do anything, in every
// channel, at all times. Three enforcement points, all calling the same
// lockdownChannel():
//   1. On bot ready — full guild sync, in case anything changed while
//      the bot was offline.
//   2. On channelCreate — locks the role down on brand new channels
//      immediately, so there's no window where a new channel is open to it.
//   3. On channelUpdate — if someone (accidentally or maliciously) loosens
//      the role's overwrite on an existing channel, it gets put back.
// This mirrors the existing anti-nuke module's "watch and re-assert"
// pattern rather than a one-time setup script, since permission overwrites
// can be changed at any time by anyone with Manage Channels/Roles.

// Every permission that would let someone see or do anything, denied
// across every channel type in one shot — discord.js silently ignores
// flags that don't apply to a given channel type (e.g. Connect on a text
// channel), so one shared deny set is safe to apply everywhere rather
// than branching per channel type.
const LOCKDOWN_DENY = {
  ViewChannel: false,
  SendMessages: false,
  SendMessagesInThreads: false,
  CreatePublicThreads: false,
  CreatePrivateThreads: false,
  AddReactions: false,
  AttachFiles: false,
  EmbedLinks: false,
  UseApplicationCommands: false,
  UseExternalApps: false,
  UseExternalEmojis: false,
  UseExternalStickers: false,
  CreateInstantInvite: false,
  ReadMessageHistory: false,
  SendTTSMessages: false,
  ManageMessages: false,
  ManageThreads: false,
  MentionEveryone: false,
  ManageWebhooks: false,
  Connect: false,
  Speak: false,
  Stream: false,
  RequestToSpeak: false,
  MuteMembers: false,
  DeafenMembers: false,
  MoveMembers: false,
  UseVAD: false,
  PrioritySpeaker: false,
  UseEmbeddedActivities: false,
  UseSoundboard: false,
  UseExternalSounds: false,
  CreateEvents: false,
  SendVoiceMessages: false,
  SendPolls: false
};

// Small stagger between per-channel calls on a full sync — discord.js's
// REST manager already queues/retries on 429s automatically, but spacing
// these out avoids bursting a large server's channel list all at once.
const SYNC_STAGGER_MS = 300;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Applies the lockdown deny-set for the guild's configured quarantine role
 * to a single channel. Uses .permissionOverwrites.edit() (not .set())
 * deliberately — edit() only touches this one role's entry and leaves
 * every other role's/member's overwrite on the channel untouched, whereas
 * .set() would require reconstructing the full overwrite array and risks
 * wiping out unrelated overwrites if done carelessly. This is the correct
 * choice here specifically because it's one role being edited per
 * channel, not multiple roles being edited in a loop on the same channel
 * (that different pattern is what actually causes the silent multi-minute
 * rate limit — see the recurring-bugs note for this codebase).
 */
async function lockdownChannel(channel) {
  if (!channel?.guild || !channel?.permissionOverwrites?.edit) return false;
  const quarantineRoleId = QUARANTINE_ROLE_ID;

  try {
    await channel.permissionOverwrites.edit(quarantineRoleId, LOCKDOWN_DENY, {
      reason: 'Quarantine role lockdown enforcement'
    });
    return true;
  } catch (err) {
    console.error(`[quarantineEnforcer] Failed to lock down #${channel.name} (${channel.id}):`, err.message);
    return false;
  }
}

/**
 * Full-guild sync — call once on bot ready. Iterates every channel the
 * bot can see and applies the lockdown, staggered to be gentle on rate
 * limits. Per-channel failures (missing Manage Roles/Channels permission
 * in a specific channel, etc.) are logged and skipped rather than
 * aborting the whole sync.
 */
async function syncQuarantineLockdown(guild) {
  const quarantineRoleId = QUARANTINE_ROLE_ID;
  await guild.roles.fetch().catch(err => console.error(`[quarantineEnforcer] Could not refresh roles for ${guild.name}:`, err.message));
  if (!guild.roles.cache.has(quarantineRoleId)) return { skipped: true, reason: `Quarantine role ${quarantineRoleId} was not found in this server.` };

  await guild.channels.fetch().catch(err => {
    console.error(`[quarantineEnforcer] Could not refresh channel list for ${guild.name}:`, err.message);
  });

  const channels = [...guild.channels.cache.values()].filter(c => c.permissionOverwrites?.edit);
  let ok = 0, failed = 0;

  for (const channel of channels) {
    const success = await lockdownChannel(channel);
    if (success) ok++; else failed++;
    await sleep(SYNC_STAGGER_MS);
  }

  console.log(`[quarantineEnforcer] Guild sync complete for ${guild.name}: ${ok} locked down, ${failed} failed (see errors above), ${channels.length} total.`);
  return { skipped: false, ok, failed, total: channels.length };
}

/**
 * Checks whether a channel's current overwrite for the quarantine role
 * still matches the required lockdown deny-set. Used by
 * the channelUpdate watcher to detect drift (someone loosened it) without
 * re-writing every channel on every single update event.
 */
async function isLockdownIntact(channel) {
  if (!channel?.guild) return true;
  const quarantineRoleId = QUARANTINE_ROLE_ID;

  const overwrite = channel.permissionOverwrites?.cache?.get(quarantineRoleId);
  if (!overwrite) return false; // no overwrite at all = not locked down
  return Object.keys(LOCKDOWN_DENY).every(flag => overwrite.deny.has(PermissionFlagsBits[flag]));
}

module.exports = { lockdownChannel, syncQuarantineLockdown, isLockdownIntact };
