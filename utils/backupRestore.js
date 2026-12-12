const { ChannelType } = require('discord.js');

const RESTORABLE_CHANNEL_TYPES = new Set([
  ChannelType.GuildCategory,
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.GuildStageVoice,
  ChannelType.GuildForum,
  ChannelType.GuildMedia
]);

function validateSnapshot(snapshot, guildId) {
  if (!snapshot || !Array.isArray(snapshot.roles) || !Array.isArray(snapshot.channels)) {
    throw new Error('This file is not a supported server snapshot.');
  }
  if (snapshot.guildId && snapshot.guildId !== guildId) {
    throw new Error('This backup belongs to a different Discord server.');
  }
  if (snapshot.roles.length > 300 || snapshot.channels.length > 5000) {
    throw new Error('The backup exceeds safe server structure limits.');
  }
  for (const channel of snapshot.channels) {
    if (!RESTORABLE_CHANNEL_TYPES.has(channel.type)) {
      throw new Error(`The backup contains an unsupported channel type (${channel.type}). Nothing was changed.`);
    }
  }
  for (const role of snapshot.roles) {
    try { BigInt(role.permissions || '0'); }
    catch { throw new Error(`The backup contains invalid permissions for role "${role.name}".`); }
  }
  return snapshot;
}

function roleCreateOptions(saved) {
  const options = {
    name: saved.name,
    color: saved.color ?? 0,
    hoist: !!saved.hoist,
    mentionable: !!saved.mentionable,
    permissions: BigInt(saved.permissions || '0')
  };
  if (saved.unicodeEmoji) options.unicodeEmoji = saved.unicodeEmoji;
  return options;
}

function roleEditOptions(saved) {
  return roleCreateOptions(saved);
}

function mappedOverwrites(saved, roleMap, guildId) {
  return (saved.permissionOverwrites || []).flatMap(overwrite => {
    const targetId = overwrite.id === guildId ? guildId : (roleMap.get(overwrite.id) || overwrite.id);
    if (overwrite.type === 0 && targetId !== guildId && !roleMap.has(overwrite.id)) return [];
    return [{
      id: targetId,
      type: overwrite.type,
      allow: BigInt(overwrite.allow || '0'),
      deny: BigInt(overwrite.deny || '0')
    }];
  });
}

function channelOptions(saved, roleMap, channelMap, guildId) {
  const options = {
    name: saved.name,
    type: saved.type,
    position: saved.position,
    permissionOverwrites: mappedOverwrites(saved, roleMap, guildId)
  };
  if (saved.type !== ChannelType.GuildCategory && saved.parentId) {
    options.parent = channelMap.get(saved.parentId) || null;
  }
  if ([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(saved.type)) {
    options.topic = saved.topic ?? null;
    options.nsfw = !!saved.nsfw;
    options.rateLimitPerUser = saved.rateLimitPerUser ?? 0;
    if (saved.defaultAutoArchiveDuration) options.defaultAutoArchiveDuration = saved.defaultAutoArchiveDuration;
  }
  if ([ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(saved.type)) {
    options.bitrate = saved.bitrate ?? undefined;
    options.userLimit = saved.userLimit ?? undefined;
    options.rtcRegion = saved.rtcRegion ?? null;
    if (saved.videoQualityMode != null) options.videoQualityMode = saved.videoQualityMode;
  }
  if ([ChannelType.GuildForum, ChannelType.GuildMedia].includes(saved.type)) {
    options.availableTags = (saved.availableTags || []).map(tag => ({
      name: tag.name,
      moderated: !!tag.moderated,
      emojiId: tag.emojiId || null,
      emojiName: tag.emojiName || null
    }));
    if (saved.defaultReactionEmoji) options.defaultReactionEmoji = saved.defaultReactionEmoji;
    if (saved.defaultSortOrder != null) options.defaultSortOrder = saved.defaultSortOrder;
    if (saved.defaultForumLayout != null) options.defaultForumLayout = saved.defaultForumLayout;
  }
  return options;
}

function channelEditOptions(saved, roleMap, channelMap, guildId) {
  const { type, position, ...options } = channelOptions(saved, roleMap, channelMap, guildId);
  return options;
}

async function rollbackCreated(createdChannels, createdRoles) {
  for (const channel of createdChannels.reverse()) await channel.delete('Rolling back incomplete backup restore').catch(() => null);
  for (const role of createdRoles.reverse()) await role.delete('Rolling back incomplete backup restore').catch(() => null);
}

/** Rebuilds backed-up structure, then removes resources that are absent from the selected snapshot. */
async function restoreSnapshot(guild, rawSnapshot) {
  const snapshot = validateSnapshot(rawSnapshot, guild.id);
  await Promise.all([guild.roles.fetch(), guild.channels.fetch()]);
  const oldRoleIds = new Set(guild.roles.cache.keys());
  const oldChannelIds = new Set(guild.channels.cache.keys());
  const roleMap = new Map([[guild.id, guild.id]]);
  const channelMap = new Map();
  const createdRoles = [];
  const createdChannels = [];
  const warnings = [];
  const orderedChannels = [...snapshot.channels].sort((a, b) => {
    const aCategory = a.type === ChannelType.GuildCategory ? 0 : 1;
    const bCategory = b.type === ChannelType.GuildCategory ? 0 : 1;
    return aCategory - bCategory || (a.position || 0) - (b.position || 0);
  });

  try {
    const orderedRoles = [...snapshot.roles].sort((a, b) => a.position - b.position);
    for (const saved of orderedRoles) {
      if (saved.id === guild.id) { roleMap.set(saved.id, guild.id); continue; }
      const existing = guild.roles.cache.get(saved.id);
      if (existing) {
        roleMap.set(saved.id, existing.id);
      } else if (saved.managed) {
        warnings.push(`Managed role "${saved.name}" no longer exists and could not be recreated.`);
      } else {
        const role = await guild.roles.create({ ...roleCreateOptions(saved), reason: 'Server backup restore' });
        createdRoles.push(role);
        roleMap.set(saved.id, role.id);
      }
    }

    // Categories are mapped first so child channels can be attached correctly.
    for (const saved of orderedChannels.filter(channel => channel.type === ChannelType.GuildCategory)) {
      const existing = guild.channels.cache.get(saved.id);
      if (existing?.type === saved.type) channelMap.set(saved.id, existing.id);
      else {
        const created = await guild.channels.create(channelOptions(saved, roleMap, channelMap, guild.id));
        createdChannels.push(created);
        channelMap.set(saved.id, created.id);
      }
    }
    for (const saved of orderedChannels.filter(channel => channel.type !== ChannelType.GuildCategory)) {
      const existing = guild.channels.cache.get(saved.id);
      if (existing?.type === saved.type) channelMap.set(saved.id, existing.id);
      else {
        const created = await guild.channels.create(channelOptions(saved, roleMap, channelMap, guild.id));
        createdChannels.push(created);
        channelMap.set(saved.id, created.id);
      }
    }
  } catch (err) {
    await rollbackCreated(createdChannels, createdRoles);
    throw new Error(`Could not prepare the backup restore; existing server structure was left in place. ${err.message}`);
  }

  // Existing resources are updated only after every missing role and channel was created.
  for (const saved of snapshot.roles) {
    const roleId = roleMap.get(saved.id);
    const role = roleId ? guild.roles.cache.get(roleId) : null;
    if (!role || role.managed || saved.id === guild.id) continue;
    await role.edit(roleEditOptions(saved), 'Server backup restore').catch(err => {
      warnings.push(`Role "${saved.name}" could not be updated: ${err.message}`);
    });
  }

  for (const saved of orderedChannels) {
    const channelId = channelMap.get(saved.id);
    const channel = channelId ? guild.channels.cache.get(channelId) : null;
    if (!channel || createdChannels.includes(channel)) continue;
    await channel.edit(channelEditOptions(saved, roleMap, channelMap, guild.id), 'Server backup restore').catch(err => {
      warnings.push(`Channel "${saved.name}" could not be updated: ${err.message}`);
    });
  }

  if (Array.isArray(snapshot.members)) {
    const members = await guild.members.fetch().catch(err => {
      warnings.push(`Member list could not be fetched, so member roles were not restored: ${err.message}`);
      return null;
    });
    if (members) {
      for (const saved of snapshot.members) {
        if (saved.userId === guild.ownerId) continue;
        const member = members.get(saved.userId);
        if (!member) continue;
        const preserve = member.roles.cache.filter(role => role.managed).map(role => role.id);
        const restored = (saved.roleIds || []).map(id => roleMap.get(id)).filter(Boolean);
        await member.roles.set([...new Set([...preserve, ...restored])], 'Server backup restore').catch(err => {
          warnings.push(`Roles for member ${saved.userId} could not be restored: ${err.message}`);
        });
        if (saved.nickname !== undefined && saved.nickname !== member.nickname) {
          await member.setNickname(saved.nickname, 'Server backup restore').catch(() => null);
        }
      }
    }
  }

  // Remove channels and roles that weren't present in the selected snapshot.
  if (warnings.length === 0) {
    const wantedChannels = new Set([...channelMap.values()]);
    for (const id of oldChannelIds) {
      if (wantedChannels.has(id)) continue;
      const channel = guild.channels.cache.get(id);
      if (channel) await channel.delete('Removed by owner-confirmed server backup restore').catch(err => {
        warnings.push(`Old channel "${channel.name}" could not be deleted: ${err.message}`);
      });
    }

    const wantedRoles = new Set([...roleMap.values()]);
    const botHighest = guild.members.me?.roles.highest.position ?? 0;
    for (const id of oldRoleIds) {
      if (id === guild.id || wantedRoles.has(id)) continue;
      const role = guild.roles.cache.get(id);
      if (!role || role.managed) continue;
      if (role.position >= botHighest) {
        warnings.push(`Old role "${role.name}" could not be deleted because it is above the bot's highest role.`);
        continue;
      }
      await role.delete('Removed by owner-confirmed server backup restore').catch(err => {
        warnings.push(`Old role "${role.name}" could not be deleted: ${err.message}`);
      });
    }
  } else {
    warnings.push('Existing channels and roles were preserved because one or more restore updates failed.');
  }

  if (snapshot.roles.length) {
    const positions = snapshot.roles.flatMap(saved => {
      const id = roleMap.get(saved.id);
      const role = id ? guild.roles.cache.get(id) : null;
      return role && id !== guild.id && !role.managed ? [{ role: id, position: saved.position }] : [];
    });
    await guild.roles.setPositions(positions).catch(err => warnings.push(`Role positions could not be fully restored: ${err.message}`));
  }

  if (snapshot.server && typeof snapshot.server === 'object') {
    const server = snapshot.server;
    const settings = {
      name: snapshot.serverName,
      verificationLevel: server.verificationLevel,
      explicitContentFilter: server.explicitContentFilter,
      defaultMessageNotifications: server.defaultMessageNotifications,
      afkTimeout: server.afkTimeout,
      afkChannel: server.afkChannelId ? (channelMap.get(server.afkChannelId) || null) : null,
      systemChannel: server.systemChannelId ? (channelMap.get(server.systemChannelId) || null) : null,
      rulesChannel: server.rulesChannelId ? (channelMap.get(server.rulesChannelId) || null) : null,
      publicUpdatesChannel: server.publicUpdatesChannelId ? (channelMap.get(server.publicUpdatesChannelId) || null) : null,
      preferredLocale: server.preferredLocale,
      premiumProgressBarEnabled: server.premiumProgressBarEnabled,
      description: server.description
    };
    for (const key of Object.keys(settings)) if (settings[key] === undefined) delete settings[key];
    await guild.edit(settings, 'Server backup restore').catch(err => warnings.push(`Some server settings could not be restored: ${err.message}`));
  }

  return {
    roles: snapshot.roles.length,
    channels: snapshot.channels.length,
    members: snapshot.members?.length || 0,
    warnings
  };
}

module.exports = { restoreSnapshot, validateSnapshot };
