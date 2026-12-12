const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const ShiftAutoInfractionConfig = require('../models/ShiftAutoInfractionConfig');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('autoinfractions')
    .setDescription('Enable or disable the automatic shift quota infractions.')
    .addStringOption(option =>
      option.setName('status')
        .setDescription('Turn auto-infractions on or off')
        .setRequired(true)
        .addChoices(
          { name: 'Enable', value: 'enable' },
          { name: 'Disable', value: 'disable' }
        )),

  async execute(interaction) {
    // Only the Server Owner can use this
    if (interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({
        content: '<a:xmark:1482372774684000306> Only the **Server Owner** can use this command.',
        flags: MessageFlags.Ephemeral
      });
    }

    const status = interaction.options.getString('status');
    const enabled = status === 'enable';

    await ShiftAutoInfractionConfig.findOneAndUpdate(
      { guildId: interaction.guild.id },
      { $set: { enabled } },
      { upsert: true }
    );

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### <a:checkmark:1482036290022015014> Auto-Infractions Updated\n` +
          `Automatic shift quota infractions are now **${enabled ? 'Enabled' : 'Disabled'}** for this server.`
        )
      );

    return interaction.reply({
      components: [container],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
    });
  }
};