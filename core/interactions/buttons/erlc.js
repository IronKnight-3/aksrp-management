// Button handlers: ER:LC.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ContainerBuilder, MessageFlags, TextDisplayBuilder, client, denyMissingRole, erlcPunishments } = require('../../shared');


module.exports = [
  // ER:LC info panel refresh button
  {
    match: (interaction) => interaction.customId === 'erlc_info_refresh',
    async handle(interaction) {
      await interaction.deferUpdate();
      try {
        const { buildInfoContainer } = require('../../../commands/erlc-info');
        const container = await buildInfoContainer(interaction.guild.id);
        return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
      } catch (err) {
        return interaction.followUp({ content: `Could not refresh: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // ERLC BOLO Approve/Deny buttons - gated to a specific approver role
  {
    match: (interaction) => interaction.customId.startsWith('erlc_bolo_approve_') || interaction.customId.startsWith('erlc_bolo_deny_'),
    async handle(interaction) {
      if (!interaction.member.roles.cache.has(erlcPunishments.BOLO_APPROVER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, erlcPunishments.BOLO_APPROVER_ROLE_ID);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const isApprove = interaction.customId.startsWith('erlc_bolo_approve_');
      const punishmentId = interaction.customId.replace(isApprove ? 'erlc_bolo_approve_' : 'erlc_bolo_deny_', '');

      const result = isApprove
        ? await erlcPunishments.approveBolo(client, interaction.guild, punishmentId, interaction.user.id)
        : await erlcPunishments.denyBolo(punishmentId, interaction.user.id);

      if (!result.ok) {
        return interaction.editReply({ content: result.error });
      }

      const resultContainer = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### ${isApprove ? '<a:checkmark:1482036290022015014> BOLO Approved' : '<a:xmark:1482372774684000306> BOLO Denied'}\n` +
            `**Punishment ID:** \`${result.doc.punishmentId}\`\n` +
            `**Player:** ${result.doc.robloxUsername}\n` +
            `**${isApprove ? 'Approved' : 'Denied'} By:** ${interaction.user.toString()}` +
            (isApprove ? '\nThe player has been banned in-game and notified where possible.' : '') +
            (result.recordWarning ? `\n\n<:hazard:1516053028258451456> ${result.recordWarning}` : '')
          )
        );

      await interaction.message.edit({ components: [resultContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      return interaction.editReply({ content: `BOLO ${isApprove ? 'approved' : 'denied'}.` });
      return CONTINUE;
    }
  },
];
