// commands/embed.js
const { 
  SlashCommandBuilder, 
  ModalBuilder, 
  TextInputBuilder, 
  TextInputStyle, 
  ActionRowBuilder 
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Deploy a highly customized embed layout using raw JSON data configuration strings.'),
    
  async execute(interaction) {
    const REQUIRED_ROLE_ID = '1482023429719724225';
    const targetRole = interaction.guild.roles.cache.get(REQUIRED_ROLE_ID);
    
    // Check if user has the role or any role positioned higher
    const hasPerms = (targetRole ? interaction.member.roles.cache.some(role => role.position >= targetRole.position) : false) || interaction.user.id === interaction.guild.ownerId;

    if (!hasPerms) {
      return denyMissingRole(interaction, REQUIRED_ROLE_ID);
    }

    // Build the popup modal container
    const modal = new ModalBuilder()
      .setCustomId('json_embed_modal')
      .setTitle('JSON Embed Configuration Layout');

    // Large paragraph text area to paste lengthy payloads
    const jsonInput = new TextInputBuilder()
      .setCustomId('json_payload_input')
      .setLabel('Paste Embed JSON Content String Here')
      .setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('{\n  "embed": {\n    "title": "Header Text", ...\n  }\n}')
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(jsonInput));
    await interaction.showModal(modal);
  }
};