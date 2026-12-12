// Modal handlers: leave of absence.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, client, loa } = require('../../shared');


module.exports = [
  // /loa manage panel -> "Request LOA" modal submit
  {
    match: (interaction) => interaction.customId.startsWith('loa_manage_modal_'),
    async handle(interaction) {
      const ownerId = interaction.customId.replace('loa_manage_modal_', '');
      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: 'This isn\'t your LOA request.', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const daysRaw = interaction.fields.getTextInputValue('days');
      const reason = interaction.fields.getTextInputValue('reason');
      const days = parseInt(daysRaw, 10);

      if (!Number.isInteger(days) || days <= 0) {
        return interaction.editReply({ content: `<a:xmark:1482372774684000306> "${daysRaw}" isn't a valid number of days.` });
      }

      const result = await loa.submitRequest(client, interaction.guild, { discordId: interaction.user.id, reason, days });

      if (!result.ok) {
        return interaction.editReply({ content: `<a:xmark:1482372774684000306> ${result.error}` });
      }

      // Refresh the manage panel this modal was opened from, if available.
      if (interaction.message) {
        const panel = await loa.buildManagePanel(interaction.guild, interaction.user.id);
        await interaction.message.edit({ components: panel.components, flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }

      return interaction.editReply({
        content: `<a:checkmark:1482036290022015014> Your LOA request has been submitted to <#${loa.LOA_REQUEST_CHANNEL_ID}> for review.`
      });
      return CONTINUE;
    }
  },
];