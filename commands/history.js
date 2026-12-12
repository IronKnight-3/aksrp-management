const { 
  SlashCommandBuilder, 
  MessageFlags, 
  ContainerBuilder, 
  TextDisplayBuilder, 
  SeparatorBuilder, 
  SeparatorSpacingSize 
} = require('discord.js');
const ModCase = require('../models/ModCase');
const { denyMissingRole } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('history')
    .setDescription('Queries database for historical tracking cases assigned to a target user profile ID.')
    .addUserOption(option => 
      option.setName('target')
        .setDescription('Target user to fetch history details')
        .setRequired(true)
    ),

  async execute(interaction) {
    // Multi-role check enforcement
    const allowedRoles = ['1482023429719724225', '1459609014865236030'];
    const memberRoles = interaction.member?.roles.cache;
    const hasRole = (memberRoles && allowedRoles.some(roleId => memberRoles.has(roleId))) || interaction.user.id === interaction.guild.ownerId;

    if (!hasRole) {
      return denyMissingRole(interaction, allowedRoles);
    }

    const targetUser = interaction.options.getUser('target');
    
    const cases = await ModCase.find({ userId: targetUser.id }).sort({ createdAt: -1 }).limit(10);
    const warnCount = await ModCase.countDocuments({ userId: targetUser.id, action: 'warn' });

    const container = new ContainerBuilder();
    
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> History Record Profile Lookup\n**User:** ${targetUser.toString()} (\`${targetUser.id}\`)\n**Total Active Warnings:** \`${warnCount}\``)
    );
    
    container.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );

    if (cases.length === 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent('*Clean slate record files. No actions recorded inside database profile schemas.*')
      );
    } else {
      let caseLogsText = '### Recent Logs (Max 10):\n';
      cases.forEach(c => {
        const issuedBy = c.moderatorId ? `<@${c.moderatorId}>` : '*Unknown (legacy case)*';
        caseLogsText += `<:dot:1515840430938259588> **[${c.caseId}]** \`${c.action.toUpperCase()}\` | Reason: *${c.reason}* — Issued by ${issuedBy}\n`;
      });
      
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(caseLogsText)
      );
    }

    return interaction.reply({ 
      components: [container], 
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral 
    });
  }
};