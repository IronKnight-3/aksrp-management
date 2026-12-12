const { SlashCommandBuilder, MessageFlags, ChannelType, PermissionFlagsBits, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const MetricsConfig = require('../models/MetricsConfig');

const OWNER_USER_ID = '1173697225914859642';
const ownershipRoleId = '1482023429719724225'; 

module.exports = {
  data: new SlashCommandBuilder()
    .setName('setup-metrics')
    .setDescription('Automatically generates locked metric tracking channels in the sidebar.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),
  async execute(interaction) {
    if (interaction.user.id !== OWNER_USER_ID && !interaction.member.roles.cache.has(ownershipRoleId) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, ownershipRoleId, 'or being the designated bot owner');
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guild = interaction.guild;
    const everyoneRole = guild.roles.everyone;

    try {
      await guild.members.fetch();

      const totalCount = guild.memberCount;
      const botCount = guild.members.cache.filter(m => m.user.bot).size;
      const humanCount = totalCount - botCount;
      const boostCount = guild.premiumSubscriptionCount || 0;

      const voiceChannelPermissions = {
        type: ChannelType.GuildVoice,
        permissionOverwrites: [
          {
            id: everyoneRole.id,
            allow: [PermissionFlagsBits.ViewChannel],
            deny: [PermissionFlagsBits.Connect] 
          }
        ]
      };

      // Clean up old metrics channels if they exist in the DB
      const existingConfig = await MetricsConfig.findOne({ guildId: guild.id });
      if (existingConfig) {
        for (const id of [existingConfig.totalVC, existingConfig.humanVC, existingConfig.botVC, existingConfig.boostVC]) {
          if (id) {
            const oldChannel = await guild.channels.fetch(id).catch(() => null);
            if (oldChannel) await oldChannel.delete().catch(() => null);
          }
        }
      }

      const totalVC = await guild.channels.create({ name: `Total: ${totalCount.toLocaleString()}`, ...voiceChannelPermissions });
      const humanVC = await guild.channels.create({ name: `Humans: ${humanCount.toLocaleString()}`, ...voiceChannelPermissions });
      const botVC = await guild.channels.create({ name: `Bots: ${botCount.toLocaleString()}`, ...voiceChannelPermissions });
      const boostVC = await guild.channels.create({ name: `Boosts: ${boostCount}`, ...voiceChannelPermissions });

      // Save to DB
      await MetricsConfig.findOneAndUpdate(
        { guildId: guild.id },
        { totalVC: totalVC.id, humanVC: humanVC.id, botVC: botVC.id, boostVC: boostVC.id },
        { upsert: true }
      );

      const resultContainer = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# <a:checkmark:1482036290022015014> Metrics Channels Created`)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `Your new automated sidebar channels are ready and will now update automatically every 10 minutes.\n\n` +
            `* ${totalVC.toString()}\n` +
            `* ${humanVC.toString()}\n` +
            `* ${botVC.toString()}\n` +
            `* ${boostVC.toString()}\n\n` +
            `> **Note:** Discord has strict rate limits on channel renames, so it will only update every 10 minutes.`
          )
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`-# ${guild.name} • Metrics System`)
        );

      return interaction.editReply({ components: [resultContainer], flags: MessageFlags.IsComponentsV2 });

    } catch (err) {
      console.error('Metrics channel layout generation failed:', err);
      return interaction.editReply({ content: 'System configuration failure while building tracking channels.' });
    }
  }
};