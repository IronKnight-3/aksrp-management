const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const mongoose = require('mongoose');
const { denyMissingPermission } = require('../utils/permissions');
const botState = require('../utils/botState');
const botControl = require('../utils/botControl');

// Raid mode used to be a separate /raid-mode command - it lives here now
// (/lockdown action:raid_enable / raid_disable / status). The old
// commands/raid-mode.js file should be deleted on the server.
const RAID_MODE_ROLE_ID = '1482023429719724225';

let Lockdown;
try {
  Lockdown = require('../models/Lockdown');
} catch (e) {
  Lockdown = mongoose.models.Lockdown || mongoose.model('Lockdown', new mongoose.Schema({
    channelId: String,
    overwrites: Array
  }));
}

const EXCLUDED_CATEGORY_ID = '1459609025783136392';

/**
 * Locks or unlocks all text channels (except the excluded category),
 * backing up/restoring permission overwrites via the Lockdown model.
 * Exported so anti-raid detection can trigger this automatically, not
 * just the manual /lockdown command.
 */
async function performLockdown(guild, action) {
  const channels = await guild.channels.fetch();
  let modifiedCount = 0;

  if (action === 'lock') {
    for (const [, channel] of channels) {
      if (channel.type !== ChannelType.GuildText || channel.parentId === EXCLUDED_CATEGORY_ID) continue;

      const currentOverwrites = channel.permissionOverwrites.cache.map(overwrite => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: overwrite.allow.bitfield.toString(),
        deny: overwrite.deny.bitfield.toString()
      }));

      // $setOnInsert: NEVER overwrite an existing snapshot - it holds the
      // channel's original pre-lock permissions. Re-locking while a
      // leftover snapshot exists must not replace the true backup with
      // the already-locked state.
      try {
        await Lockdown.findOneAndUpdate(
          { channelId: channel.id },
          { $setOnInsert: { channelId: channel.id, overwrites: currentOverwrites } },
          { upsert: true }
        );
      } catch (e) {
        console.error('[lockdown] snapshot failed for', channel.id, e.message);
        continue; // never lock a channel we couldn't back up
      }

      const edited = await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false }).catch(() => null);
      if (edited) modifiedCount++;
    }
    return { action: 'lock', modifiedCount };
  }

  if (action === 'unlock') {
    for (const [, channel] of channels) {
      if (channel.type !== ChannelType.GuildText || channel.parentId === EXCLUDED_CATEGORY_ID) continue;

      const savedData = await Lockdown.findOne({ channelId: channel.id });

      // No snapshot = this channel was never locked by lockdown. Leave its
      // permissions completely alone (the old code cleared the @everyone
      // SendMessages overwrite on EVERY channel, deleting legitimate
      // manual permissions, and never deleted empty-overwrite snapshots,
      // leaving orphan docs behind forever).
      if (!savedData) continue;

      try {
        if (Array.isArray(savedData.overwrites) && savedData.overwrites.length > 0) {
          const formattedOverwrites = savedData.overwrites.map(o => ({
            id: o.id,
            type: o.type,
            allow: BigInt(o.allow),
            deny: BigInt(o.deny)
          }));
          await channel.permissionOverwrites.set(formattedOverwrites);
        } else {
          await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: null });
        }
        await Lockdown.deleteOne({ channelId: channel.id });
        modifiedCount++;
      } catch (e) {
        // Keep the snapshot so the restore can be retried.
        console.error('[lockdown] unlock restore failed for', channel.id, e.message);
      }
    }
    // Discard snapshots for channels that no longer exist (deleted since
    // the lockdown) so they don't linger as orphan "locked" counts.
    const knownIds = new Set(channels.keys());
    const orphans = await Lockdown.find({ channelId: { $nin: [...knownIds] } }).catch(() => []);
    for (const orphan of orphans) await Lockdown.deleteOne({ _id: orphan._id }).catch(() => null);

    return { action: 'unlock', modifiedCount };
  }

  throw new Error(`Unknown lockdown action: ${action}`);
}

module.exports = {
  performLockdown,

  data: new SlashCommandBuilder()
    .setName('lockdown')
    .setDescription('Locks server channels or safely restores their previous permission state.')
    .addStringOption(option =>
      option.setName('action')
        .setDescription('Lock/unlock channels, or enable/disable raid mode')
        .setRequired(true)
        .addChoices(
          { name: 'Lock', value: 'lock' },
          { name: 'Unlock / Restore State', value: 'unlock' },
          { name: 'Raid Mode - Enable', value: 'raid_enable' },
          { name: 'Raid Mode - Disable', value: 'raid_disable' },
          { name: 'Status', value: 'status' }
        )
    )
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Reason (raid_enable only)')
        .setRequired(false)
    ),

  async execute(interaction) {
    const isOwner = interaction.user.id === interaction.guild.ownerId;
    const isRaidStaff = isOwner || interaction.member.roles.cache.has(RAID_MODE_ROLE_ID);
    const action = interaction.options.getString('action');

    if (action === 'raid_enable' || action === 'raid_disable') {
      if (!isRaidStaff) {
        return interaction.reply({ content: '<a:xmark:1482372774684000306> You do not have permission to manage raid mode.', flags: MessageFlags.Ephemeral });
      }
    } else if (!interaction.member.permissions.has(PermissionFlagsBits.ManageChannels) && !isOwner) {
      return denyMissingPermission(interaction, 'Manage Channels');
    }

    if (mongoose.connection.readyState !== 1) {
      return interaction.reply({
        content: '<a:xmark:1482372774684000306> Database processing clusters are offline.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    try {
      if (action === 'status') {
        const lockedCount = await Lockdown.countDocuments({}).catch(() => 0);
        const control = await botControl.getBotControl(interaction.guild.id).catch(() => null);
        const raid = botState.raidMode.active
          ? { active: true, since: botState.raidMode.since, triggeredBy: botState.raidMode.triggeredBy, reason: botState.raidMode.reason }
          : control?.raidMode;
        const container = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `### <:shield1:1515840442023805089> Lockdown & Raid Status\n` +
              `> **Locked channels (snapshots):** \`${lockedCount}\`\n` +
              `> **Raid mode:** ${raid?.active ? `<a:checkmark:1482036290022015014> ACTIVE since <t:${Math.floor((raid.since || Date.now()) / 1000)}:R> by ${raid.by || raid.triggeredBy || 'auto'}` : 'Off'}\n` +
              `> **Joins:** ${interaction.guild.verificationLevel >= 3 ? 'LOCKED (verification level 3+)' : 'Open'}`
            )
          );
        return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
      }

      const effectiveAction = action === 'raid_enable' ? 'lock' : action === 'raid_disable' ? 'unlock' : action;
      const { modifiedCount } = await performLockdown(interaction.guild, effectiveAction);

      let headline;
      if (action === 'raid_enable') {
        const reason = interaction.options.getString('reason') || 'Manual raid mode via /lockdown';
        botState.raidMode = { active: true, since: Date.now(), triggeredBy: `<@${interaction.user.id}>`, reason };
        await botControl.setRaidModeDb(interaction.guild.id, true, interaction.user.id, reason);
        headline = `### <:hazard:1516053028258451456> Raid Mode Enabled\nLocked \`${modifiedCount}\` text channels and activated anti-raid quarantine for suspicious new joiners.\n> **Reason:** ${reason}`;
      } else if (action === 'raid_disable') {
        botState.raidMode = { active: false, since: null, triggeredBy: null, reason: null };
        await botControl.setRaidModeDb(interaction.guild.id, false, interaction.user.id, 'Disabled via /lockdown');
        headline = `### <a:checkmark:1482036290022015014> Raid Mode Disabled\nRestored \`${modifiedCount}\` channels. Normal joins resumed.`;
      } else if (action === 'unlock' && botState.raidMode.active) {
        botState.raidMode = { active: false, since: null, triggeredBy: null, reason: null };
        await botControl.setRaidModeDb(interaction.guild.id, false, interaction.user.id, 'Unlocked via /lockdown');
        headline = `### <a:checkmark:1482036290022015014> Server Unlocked\nSuccessfully restored \`${modifiedCount}\` channels to their previous permission state. Raid mode also turned off.`;
      } else {
        headline = action === 'lock'
          ? `### <:hazard:1516053028258451456> Server Locked Down\nSuccessfully locked \`${modifiedCount}\` text channels and cached original permissions.`
          : `### <a:checkmark:1482036290022015014> Server Unlocked\nSuccessfully restored \`${modifiedCount}\` channels to their previous permission state.`;
      }

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(headline));

      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    } catch (error) {
      console.error('Lockdown fault:', error);
      return interaction.editReply({ content: `<a:xmark:1482372774684000306> An error occurred: \`${error.message}\`` });
    }
  }
};