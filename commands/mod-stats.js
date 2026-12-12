const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const ModCase = require('../models/ModCase');
const { denyMissingRole } = require('../utils/permissions');

const HIGH_MOD_ROLES = [
  '1482018691439923374', 
  '1482018254158565416', 
  '1482018777347395766', 
  '1482023429719724225'  
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('staffstats')
    .setDescription('Displays moderation audit action statistics for a specific staff member.')
    .addUserOption(option =>
      option.setName('target')
        .setDescription('The staff member whose metrics you want to analyze')
        .setRequired(true)),
        
  async execute(interaction) {
    const hasPermission = HIGH_MOD_ROLES.some(roleId => interaction.member.roles.cache.has(roleId)) || interaction.user.id === interaction.guild.ownerId;
    
    if (!hasPermission) {
      return denyMissingRole(interaction, HIGH_MOD_ROLES);
    }

    await interaction.deferReply({ ephemeral: true });
    const targetStaff = interaction.options.getUser('target');

    try {
      const totalActions = await ModCase.countDocuments({ moderatorId: targetStaff.id });
      const warns = await ModCase.countDocuments({ moderatorId: targetStaff.id, action: 'warn' });
      const mutes = await ModCase.countDocuments({ moderatorId: targetStaff.id, action: 'mute' });
      const kicks = await ModCase.countDocuments({ moderatorId: targetStaff.id, action: 'kick' });
      const bans = await ModCase.countDocuments({ moderatorId: targetStaff.id, action: 'ban' });

      const container = new ContainerBuilder();
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <:id_card:1515840433547116685> Staff Activity Metric Analytics\n**Moderator Profile:** ${targetStaff.toString()} (${targetStaff.id})\n\nDetailed breakdown of all ledger points mapped to this administrator profile across system logs:`));
      container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

      const statsGrid = [
        `<:dot:1515840430938259588> **Total Tracked Violations Processed:** \`${totalActions}\``,
        `<:dot:1515840430938259588> **Warnings Assigned:** \`${warns}\``,
        `<:dot:1515840430938259588> **Mutes Handled:** \`${mutes}\``,
        ` Boot Records (**Kicks**): \`${kicks}\``,
        `<:dot:1515840430938259588> BansAssigned: (**Bans**): \`${bans}\``
      ].join('\n');

      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(statsGrid));

      return interaction.editReply({
        components: [container],
        flags: MessageFlags.IsComponentsV2
      });
    } catch (error) {
      console.error('Error fetching staff metrics:', error);
      const errBox = new ContainerBuilder();
      errBox.addTextDisplayComponents(new TextDisplayBuilder().setContent('### <a:xmark:1482372774684000306> Database Query Interruption\nCould not compile profile database data matrices.'));
      return interaction.editReply({ components: [errBox], flags: MessageFlags.IsComponentsV2 });
    }
  }
};