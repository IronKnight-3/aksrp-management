const { 
  SlashCommandBuilder, PermissionFlagsBits, MessageFlags, 
  ContainerBuilder, TextDisplayBuilder 
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('say')
    .setDescription('Make the bot repeat a message in the current channel')
    .addStringOption(option =>
      option.setName('message')
        .setDescription('The text message for the bot to repeat')
        .setRequired(true)
    )
    .addStringOption(option =>
      option.setName('style')
        .setDescription('Choose the formatting layout style')
        .setRequired(false)
        .addChoices(
          { name: 'Plain Text Message', value: 'plain' },
          { name: 'Stylized V2 Container Box', value: 'container' }
        )
    ),

  async execute(interaction) {
    const textMessage = interaction.options.getString('message');
    const style = interaction.options.getString('style') || 'plain';

    // 1. STAFF PERMISSION LOCK
    const requiredStaffRole = '1482023429719724225';
    const memberRoles = interaction.member.roles.cache;
    const isStaff = memberRoles.has(requiredStaffRole) || interaction.member.permissions.has(PermissionFlagsBits.Administrator) || interaction.user.id === interaction.guild.ownerId;

    if (!isStaff) {
      return denyMissingRole(interaction, requiredStaffRole, 'or the Administrator permission');
    }

    try {
      // Acknowledge immediately and ephemerally so the channel never sees this part
      await interaction.reply({
        content: 'Broadcast delivered successfully.',
        ephemeral: true
      });

      // 2. ROUTE THE OUTPUT EXACTLY ONCE
      if (style === 'container') {
        const sayContainer = new ContainerBuilder();
        sayContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(textMessage)
        );

        await interaction.channel.send({
          components: [sayContainer],
          flags: MessageFlags.IsComponentsV2
        });
      } else {
        // Plain Text Message route
        await interaction.channel.send({
          content: textMessage,
          allowedMentions: { parse: ['users', 'roles'] } 
        });
      }

    } catch (err) {
      console.error('Error executing say command:', err);
      // If an error happens after the reply, use followUp
      await interaction.followUp({ content: `Broadcast failed: ${err.message}`, ephemeral: true }).catch(() => null);
    }
  }
};