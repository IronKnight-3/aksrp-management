// Button handlers: leave of absence.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, client, denyMissingRole, loa } = require('../../shared');


module.exports = [
  // /loa manage panel buttons — ephemeral, only usable by the panel's owner
  {
    match: (interaction) => interaction.customId.startsWith('loa_manage_'),
    async handle(interaction) {
      const rest = interaction.customId.replace('loa_manage_', '');
      const [action, ownerId, loaIdPart] = rest.split('_');

      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: 'This isn\'t your LOA panel.', flags: MessageFlags.Ephemeral });
      }

      if (action === 'request') {
        const modal = new ModalBuilder().setCustomId(`loa_manage_modal_${interaction.user.id}`).setTitle('Request Leave of Absence');
        const daysInput = new TextInputBuilder()
          .setCustomId('days')
          .setLabel(`Duration in days (minimum ${loa.MIN_LOA_DAYS})`)
          .setStyle(TextInputStyle.Short)
          .setPlaceholder('7')
          .setRequired(true);
        const reasonInput = new TextInputBuilder()
          .setCustomId('reason')
          .setLabel('Reason')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('Be specific — vague reasons are auto-rejected.')
          .setRequired(true);
        modal.addComponents(
          new ActionRowBuilder().addComponents(daysInput),
          new ActionRowBuilder().addComponents(reasonInput)
        );
        return interaction.showModal(modal);
      }

      await interaction.deferUpdate();

      const loaId = loaIdPart !== 'none' ? loaIdPart : null;
      let result = null;
      if (loaId && action === 'cancel') result = await loa.cancelRequest(interaction.guild, loaId, interaction.user.id);
      else if (loaId && action === 'endearly') result = await loa.endEarly(interaction.guild, loaId, interaction.user.id);

      const panel = await loa.buildManagePanel(interaction.guild, interaction.user.id);
      await interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });

      if (result && !result.ok) {
        await interaction.followUp({ content: `<a:xmark:1482372774684000306> ${result.error}`, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return;
      return CONTINUE;
    }
  },
  // LOA Approve/Deny buttons — gated to the LOA reviewer role
  {
    match: (interaction) => interaction.customId.startsWith('loa_approve_') || interaction.customId.startsWith('loa_deny_'),
    async handle(interaction) {
      if (!interaction.member.roles.cache.has(loa.LOA_REVIEWER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, loa.LOA_REVIEWER_ROLE_ID);
      }

      const isApprove = interaction.customId.startsWith('loa_approve_');
      const loaId = interaction.customId.replace(isApprove ? 'loa_approve_' : 'loa_deny_', '');

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const result = isApprove
        ? await loa.approveRequest(client, interaction.guild, loaId, interaction.user.id)
        : await loa.denyRequest(client, interaction.guild, loaId, interaction.user.id, null);

      if (!result.ok) {
        return interaction.editReply({ content: result.error });
      }

      return interaction.editReply({
        content: `<a:checkmark:1482036290022015014> LOA request ${isApprove ? 'approved' : 'denied'} for <@${result.loa.discordId}>.`,
        allowedMentions: { parse: [] }
      });
      return CONTINUE;
    }
  },
];