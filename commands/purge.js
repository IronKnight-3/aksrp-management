const { 
  SlashCommandBuilder, 
  PermissionFlagsBits, 
  MessageFlags, 
  ContainerBuilder, 
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

function buildContainer({ accentColor, title, body }) {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}`));
  container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Delete a specified amount of messages from this channel')
    .addIntegerOption(option =>
      option.setName('amount')
        .setDescription('Amount of messages to delete (1-100)')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(100)
    ),

  async execute(interaction) {
    const allowedRoles = ['1482023429719724225', '1459609014865236030'];
    const memberRoles = interaction.member.roles.cache;
    const hasRole = allowedRoles.some(roleId => memberRoles.has(roleId)) || interaction.user.id === interaction.guild.ownerId;

    if (!hasRole) {
      return denyMissingRole(interaction, allowedRoles);
    }

    // Targets the channel where the command was sent
    const targetChannel = interaction.channel;
    const amount = interaction.options.getInteger('amount');

    await interaction.deferReply({ ephemeral: true });

    try {
      const deletedMessages = await targetChannel.bulkDelete(amount, true);
      
      const purgeContainer = buildContainer({
        accentColor: 0x57F287,
        title: '<a:checkmark:1482036290022015014> Channel Scrub Completed',
        body: `Successfully purged \`${deletedMessages.size}\` messages from this channel.`
      });

      return interaction.editReply({
        components: [purgeContainer],
        flags: MessageFlags.IsComponentsV2
      });
    } catch (error) {
      console.error('<a:xmark:1482372774684000306> Purge Error:', error);
      
      const errorContainer = buildContainer({
        accentColor: 0xED4245,
        title: '<a:xmark:1482372774684000306> Purge Failed',
        body: 'Failed to purge messages. Discord API rules dictate that messages older than 14 days cannot be bulk deleted.'
      });

      return interaction.editReply({
        components: [errorContainer],
        flags: MessageFlags.IsComponentsV2
      });
    }
  }
};