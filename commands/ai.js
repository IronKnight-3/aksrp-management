const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const AiConfig = require('../models/AiConfig');
const { denyMissingRole } = require('../utils/permissions');

// Only this role can toggle the AI assistant module for the server.
const ALLOWED_ROLE_ID = '1482145804440305785';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ai')
    .setDescription('Enable or disable the AI assistant (-ask) module server-wide.')
    .addSubcommand(sub => sub.setName('enable').setDescription('Enable the AI assistant module for this server.'))
    .addSubcommand(sub => sub.setName('disable').setDescription('Disable the AI assistant module for this server.')),

  async execute(interaction) {
    if (!interaction.member.roles.cache.has(ALLOWED_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, ALLOWED_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const sub = interaction.options.getSubcommand();
    const enabled = sub === 'enable';

    await AiConfig.findOneAndUpdate(
      { guildId: interaction.guild.id },
      { $set: { enabled } },
      { upsert: true }
    );

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          enabled
            ? `### <a:checkmark:1482036290022015014> AI Module Enabled\nThe \`-ask\` assistant command is now active for this server.`
            : `### <a:xmark:1482372774684000306> AI Module Disabled\nThe \`-ask\` assistant command is now disabled for this server.`
        )
      );

    return interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2
    });
  }
};