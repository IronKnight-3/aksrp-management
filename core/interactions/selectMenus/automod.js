// Select menu handlers: automod review.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, requireConfiguredRole } = require('../../shared');


module.exports = [
  // Automod "Change Punishment" select menu
  {
    match: (interaction) => interaction.customId.startsWith('automod_change_select_'),
    async handle(interaction) {
      try {
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        const caseId = interaction.customId.replace('automod_change_select_', '');
        const chosenAction = interaction.values[0];

        const reasonModal = new ModalBuilder()
          .setCustomId(`automod_change_modal_${caseId}_${chosenAction}`)
          .setTitle('Confirm Punishment Reason');

        const reasonInput = new TextInputBuilder()
          .setCustomId('automod_reason_input')
          .setLabel('Reason (shown in the case log)')
          .setStyle(TextInputStyle.Paragraph)
          .setPlaceholder('Enter the reason for this action...')
          .setRequired(true);

        reasonModal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
        return await interaction.showModal(reasonModal);
      } catch (err) {
        console.error('automod_change_select fault:', err);
        return interaction.reply({ content: `Something went wrong: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];