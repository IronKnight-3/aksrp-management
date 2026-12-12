// Shared server structural snapshot logic — same shape /backup has always
// produced, extracted here so both the manual command and the automatic
// scheduled sweep write identical backup files.

const fs = require('fs');
const path = require('path');
const { ChannelType } = require('discord.js');

const BACKUPS_DIR = path.join(__dirname, '..', 'backups');
const MAX_AUTO_BACKUPS = 1; // only the most recent auto-backup is kept — each new one deletes the last

function serializeChannel(channel) {
  return {
    name: channel.name,
    id: channel.id,
    type: channel.type,
    parentId: channel.parentId,
    position: channel.position,
    topic: channel.topic ?? null,
    nsfw: channel.nsfw ?? false,
    rateLimitPerUser: channel.rateLimitPerUser ?? 0,
    bitrate: channel.bitrate ?? null,
    userLimit: channel.userLimit ?? 0,
    rtcRegion: channel.rtcRegion ?? null,
    videoQualityMode: channel.videoQualityMode ?? null,
    defaultAutoArchiveDuration: channel.defaultAutoArchiveDuration ?? null,
    defaultThreadRateLimitPerUser: channel.defaultThreadRateLimitPerUser ?? null,
    availableTags: channel.availableTags?.map(tag => ({
      name: tag.name,
      moderated: tag.moderated,
      emojiId: tag.emojiId,
      emojiName: tag.emojiName
    })) ?? [],
    defaultReactionEmoji: channel.defaultReactionEmoji ?? null,
    defaultSortOrder: channel.defaultSortOrder ?? null,
    defaultForumLayout: channel.defaultForumLayout ?? null,
    permissionOverwrites: channel.permissionOverwrites?.cache?.map(overwrite => ({
      id: overwrite.id,
      type: overwrite.type,
      allow: overwrite.allow.bitfield.toString(),
      deny: overwrite.deny.bitfield.toString()
    })) ?? []
  };
}

async function buildSnapshot(guild, triggeredByLabel) {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.members.fetch()]);
  const supportedChannelTypes = new Set([
    ChannelType.GuildCategory,
    ChannelType.GuildText,
    ChannelType.GuildAnnouncement,
    ChannelType.GuildVoice,
    ChannelType.GuildStageVoice,
    ChannelType.GuildForum,
    ChannelType.GuildMedia
  ]);
  return {
    backupVersion: 2,
    guildId: guild.id,
    serverName: guild.name,
    backupTimestamp: new Date().toISOString(),
    triggeredBy: triggeredByLabel,
    server: {
      verificationLevel: guild.verificationLevel,
      explicitContentFilter: guild.explicitContentFilter,
      defaultMessageNotifications: guild.defaultMessageNotifications,
      afkTimeout: guild.afkTimeout,
      afkChannelId: guild.afkChannelId,
      systemChannelId: guild.systemChannelId,
      rulesChannelId: guild.rulesChannelId,
      publicUpdatesChannelId: guild.publicUpdatesChannelId,
      preferredLocale: guild.preferredLocale,
      premiumProgressBarEnabled: guild.premiumProgressBarEnabled,
      description: guild.description
    },
    roles: guild.roles.cache.map(r => ({
      name: r.name,
      id: r.id,
      color: r.color,
      hoist: r.hoist,
      mentionable: r.mentionable,
      permissions: r.permissions.bitfield.toString(),
      position: r.position,
      managed: r.managed,
      unicodeEmoji: r.unicodeEmoji ?? null
    })),
    channels: guild.channels.cache
      .filter(channel => supportedChannelTypes.has(channel.type))
      .map(serializeChannel),
    members: guild.members.cache.map(member => ({
      userId: member.id,
      roleIds: member.roles.cache.filter(role => role.id !== guild.id && !role.managed).map(role => role.id),
      nickname: member.nickname
    }))
  };
}

/**
 * Writes a snapshot to disk and returns the filename. `prefix` distinguishes
 * manual backups from automatic ones so pruning only ever touches its own.
 */
async function writeSnapshot(guild, triggeredByLabel, prefix = 'manual-backup') {
  await fs.promises.mkdir(BACKUPS_DIR, { recursive: true });

  const backupData = await buildSnapshot(guild, triggeredByLabel);
  const filename = `${prefix}-${Date.now()}.json`;
  const finalPath = path.join(BACKUPS_DIR, filename);
  const tempPath = `${finalPath}.tmp`;
  await fs.promises.writeFile(tempPath, JSON.stringify(backupData), { encoding: 'utf8', flag: 'wx' });
  await fs.promises.rename(tempPath, finalPath);
  return filename;
}

/**
 * Deletes the oldest auto-backups beyond MAX_AUTO_BACKUPS so the backups/
 * folder doesn't grow forever. Only ever touches files with the given
 * prefix — manual backups and other prefixes are left alone.
 */
function pruneOldBackups(prefix = 'auto-backup') {
  if (!fs.existsSync(BACKUPS_DIR)) return;

  const files = fs.readdirSync(BACKUPS_DIR)
    .filter(f => f.startsWith(`${prefix}-`) && f.endsWith('.json'))
    .map(f => ({ name: f, time: fs.statSync(path.join(BACKUPS_DIR, f)).mtimeMs }))
    .sort((a, b) => b.time - a.time); // newest first

  const toDelete = files.slice(MAX_AUTO_BACKUPS);
  for (const f of toDelete) {
    fs.unlinkSync(path.join(BACKUPS_DIR, f.name));
  }
  if (toDelete.length) {
    console.log(`[Auto Backup] Pruned ${toDelete.length} old backup file(s), keeping the ${MAX_AUTO_BACKUPS} most recent.`);
  }
}

module.exports = { buildSnapshot, writeSnapshot, pruneOldBackups, BACKUPS_DIR, MAX_AUTO_BACKUPS };
