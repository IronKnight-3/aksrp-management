// Button handlers: activity checks.
const { CONTINUE } = require('../dispatch');
const { ActivityCheck, ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('../../shared');

module.exports = [
  {
    match: (interaction) => interaction.customId === 'activity_react',
    async handle(interaction) {
      const checkData = await ActivityCheck.findOne({ messageId: interaction.message.id, ended: false });
      if (!checkData) {
        const errLayout = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Session Expired\nThis activity check verification cycle is no longer active.`)
          );
        return await interaction.reply({ components: [errLayout.toJSON()], flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
      }

      // FIXED: Check if the user has the required role (Server Owner bypasses this)
      if (interaction.user.id !== interaction.guild.ownerId) {
        if (!interaction.member.roles.cache.has(checkData.roleId)) {
          const roleWarningLayout = new ContainerBuilder()
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Missing Role\nYou cannot confirm presence because you do not have the <@&${checkData.roleId}> role required for this activity check.`)
            );
          return await interaction.reply({ components: [roleWarningLayout.toJSON()], flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
        }
      }

      if (checkData.participants.includes(interaction.user.id)) {
        const warningLayout = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`### <:hazard:1516053028258451456> Duplicate Action\nYou have already verified your presence for this specific check cycle.`)
          );
        return await interaction.reply({ components: [warningLayout.toJSON()], flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
      }
      
      checkData.participants.push(interaction.user.id);
      await checkData.save();

      const successLayout = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Verification Confirmed\nYour presence status has been successfully recorded into the database registers.`)
        );
      return await interaction.reply({ components: [successLayout.toJSON()], flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
    }
  },
  {
    match: (interaction) => interaction.customId === 'activity_view',
    async handle(interaction) {
      const checkData = await ActivityCheck.findOne({ messageId: interaction.message.id, ended: false });
      if (!checkData) {
        const errLayout = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Session Expired\nThis activity check verification cycle is no longer active.`)
          );
        return await interaction.reply({ components: [errLayout.toJSON()], flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
      }
      const participantCount = checkData.participants.length;
      let displayContent = `### <:folder:1509564562322751719> Current Submission Count\n` +
        `* **Total Logged:** \`${participantCount}\` verified members.\n\n`;
      
      if (participantCount > 0) {
        const displayLimit = 50;
        const displayedParticipants = checkData.participants.slice(0, displayLimit).map(id => `<@${id}>`).join(', ');
        displayContent += `**Verified Accounts:**\n${displayedParticipants}`;
        if (participantCount > displayLimit) {
          displayContent += `\n\n*...and ${participantCount - displayLimit} more members.*`;
        }
      } else {
        displayContent += `> *No participants have registered their presence yet.*`;
      }

      const viewLayout = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(displayContent)
        );
      return await interaction.reply({ components: [viewLayout.toJSON()], flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
    }
  },
];