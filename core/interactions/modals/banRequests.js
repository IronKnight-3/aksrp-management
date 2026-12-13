// Modal handlers: ban requests.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, ModCase, TextDisplayBuilder, client, getGuildConfig, requireConfiguredRole } = require('../../shared');


module.exports = [
  // Ban Request Approve Modal -> actually executes the ban with the provided reason
  {
    match: (interaction) => interaction.customId.startsWith('ban_req_approve_modal_'),
    async handle(interaction) {
      if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const parts = interaction.customId.split('_');
      const caseId = parts[4];
      const targetId = parts[5];
      const originalMessageId = parts[6];
      const banReason = interaction.fields.getTextInputValue('approve_reason_input');

      try {
        const targetUser = await client.users.fetch(targetId).catch(() => null);
        if (targetUser) {
          const { getGuildConfig } = require('../../../utils/guildConfig');
          const banReqConfig = await getGuildConfig(interaction.guild.id);
          // Web dashboard appeals (/appeals) win over the stored appeal.gg link.
          const dashboardBase = (process.env.DASHBOARD_URL || '').replace(/\/+$/, '');
          const appealUrl = dashboardBase ? `${dashboardBase}/appeals` : banReqConfig.settings?.banAppealUrl;

          const dmNotificationLayout = new ContainerBuilder()
            .addTextDisplayComponents(
              new TextDisplayBuilder().setContent(
                `# <:hazard:1516053028258451456> Notice of Server Ban\n` +
                `You have been banned from **${interaction.guild.name}** following a formal incident review.\n\n` +
                `* **<:folder:1509564562322751719> Reference Case ID:** \`${caseId}\`\n` +
                `* **<:document:1515840428996562946> Reason:** ${banReason}` +
                (appealUrl ? `\n\nIf you believe this administrative sanction was carried out incorrectly, click the button below to file an appeal.` : '')
              )
            );

          if (appealUrl) {
            dmNotificationLayout.addActionRowComponents(
              new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setLabel('Submit Appeal')
                  .setStyle(ButtonStyle.Link)
                  .setURL(appealUrl)
              )
            );
          }

          await targetUser.send({ components: [dmNotificationLayout], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        }

        await interaction.guild.members.ban(targetId, { reason: `Approved Ban Request: Case ID ${caseId} - ${banReason}` });
        await ModCase.updateOne({ caseId }, { $set: { reason: banReason, active: false } }).catch(() => null);

        const approvedLayout = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `### <a:checkmark:1482036290022015014> Ban Request Approved\n` +
              `Case ID \`${caseId}\` has been finalized. Target user <@${targetId}> banned by <@${interaction.user.id}>.\n\n` +
              `> **Reason:** ${banReason}`
            )
          );

        // Don't rely on interaction.message carrying through from the
        // original button click to this modal submission - fetch the
        // message explicitly via the ID embedded in the modal's customId
        // instead, and log clearly if that somehow fails rather than
        // silently leaving the request embed stale.
        const originalMessage = await interaction.channel.messages.fetch(originalMessageId).catch(err => {
          console.error(`Ban request approve: failed to fetch original message ${originalMessageId} for case ${caseId}:`, err.message);
          return null;
        });
        if (originalMessage) {
          await originalMessage.edit({ components: [approvedLayout], flags: MessageFlags.IsComponentsV2 }).catch(err =>
            console.error(`Ban request approve: failed to edit original message ${originalMessageId} for case ${caseId}:`, err.message));
        } else {
          console.error(`Ban request approve: original message ${originalMessageId} for case ${caseId} could not be found - embed left stale.`);
        }

        return await interaction.followUp({ content: 'Ban request approved and target successfully banned.', flags: MessageFlags.Ephemeral });
      } catch (error) {
        console.error('Ban request approval fault:', error);
        return await interaction.followUp({ content: `<a:xmark:1482372774684000306> Failed to execute ban: User might have already left or has a higher role.`, flags: MessageFlags.Ephemeral });
      }
      return CONTINUE;
    }
  },
  // Ban Request Deny Modal -> dismisses the case with the provided reason
  {
    match: (interaction) => interaction.customId.startsWith('ban_req_deny_modal_'),
    async handle(interaction) {
      if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const parts = interaction.customId.split('_');
      const caseId = parts[4];
      const targetId = parts[5];
      const originalMessageId = parts[6];
      const denyReason = interaction.fields.getTextInputValue('deny_request_reason_input');

      await ModCase.deleteOne({ caseId }).catch(() => null);

      const deniedLayout = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <a:xmark:1482372774684000306> Ban Request Denied\n` +
            `Case ID \`${caseId}\` regarding <@${targetId}> has been formally dismissed by <@${interaction.user.id}>.\n\n` +
            `> **Reason:** ${denyReason}`
          )
        );

      const originalMessage = await interaction.channel.messages.fetch(originalMessageId).catch(err => {
        console.error(`Ban request deny: failed to fetch original message ${originalMessageId} for case ${caseId}:`, err.message);
        return null;
      });
      if (originalMessage) {
        await originalMessage.edit({ components: [deniedLayout], flags: MessageFlags.IsComponentsV2 }).catch(err =>
          console.error(`Ban request deny: failed to edit original message ${originalMessageId} for case ${caseId}:`, err.message));
      } else {
        console.error(`Ban request deny: original message ${originalMessageId} for case ${caseId} could not be found - embed left stale.`);
      }

      return await interaction.followUp({ content: 'Ban request has been successfully rejected.', flags: MessageFlags.Ephemeral });
      return CONTINUE;
    }
  },
];