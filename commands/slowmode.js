const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

// Define the allowed role IDs
const ALLOWED_ROLES = ['1459609014865236030', '1482023429719724225'];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Manually set the channel slowmode duration.')
    .addIntegerOption(option => 
      option.setName('seconds')
        .setDescription('Number of seconds (0 to disable)')
        .setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels), // Basic client-side permission lock
  async execute(interaction) {
    // Check if the member has at least one of the required roles
    const hasRole = interaction.member.roles.cache.some(role => ALLOWED_ROLES.includes(role.id)) || interaction.user.id === interaction.guild.ownerId;

    if (!hasRole) {
      return denyMissingRole(interaction, ALLOWED_ROLES);
    }

    const seconds = interaction.options.getInteger('seconds');
    
    if (seconds < 0 || seconds > 21600) {
      return interaction.reply({ content: '<a:xmark:1482372774684000306> Seconds parameter must be between 0 and 21600.', ephemeral: true });
    }

    await interaction.channel.setRateLimitPerUser(seconds, `Command executed by ${interaction.user.tag}`);

    const container = new ContainerBuilder();
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <:clock_var_2:1515840425628270653> Slowmode Updated\nThis channel slowmode has been updated directly to **${seconds}s** by ${interaction.user.toString()}.`));
    
    return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 });
  }
};