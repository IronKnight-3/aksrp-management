const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const { writeSnapshot } = require('../utils/backupSnapshot');

// Strict Single-Role Enforcement Variable
const MANAGER_ROLE_ID = '1482023429719724225';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('backup')
    .setDescription('Manually triggers an immediate structural security snapshot of the server.'),
  async execute(interaction) {
    // Restrict usage exclusively to the designated Manager role
    if (!interaction.member.roles.cache.has(MANAGER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MANAGER_ROLE_ID);
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      const filename = await writeSnapshot(interaction.guild, `${interaction.user.tag} (${interaction.user.id})`, 'manual-backup');

      const container = new ContainerBuilder();
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### Manual Backup Successful\nA server snapshot with roles, channels, permissions, server settings, and member role assignments has been saved in the bot's backups/ folder. Message history and active threads are not included.\n\n**File Name:** \`${filename}\``)
      );

      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });

    } catch (err) {
      console.error('Manual backup generation error:', err);
      return interaction.editReply({ content: '<a:xmark:1482372774684000306> Failed to generate server backup file cleanly.' });
    }
  }
};
