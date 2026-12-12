const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { generateAndPostGraph } = require('../utils/activityGraph');
const { denyMissingRole } = require('../utils/permissions');

const MANAGER_ROLE_ID = '1482023429719724225';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('activity-graph')
    .setDescription('Generate and post the weekly server activity graph.'),

  async execute(interaction) {
    if (interaction.user.id !== interaction.guild.ownerId && !interaction.member.roles.cache.has(MANAGER_ROLE_ID)) {
      return denyMissingRole(interaction, MANAGER_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    
    await generateAndPostGraph(interaction.client, interaction.channel.id);
    
    return interaction.editReply({ content: '<a:checkmark:1482036290022015014> Activity graph generated successfully.' });
  }
};