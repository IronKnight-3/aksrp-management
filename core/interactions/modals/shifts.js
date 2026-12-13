// Modal handlers: staff shifts.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, shifts } = require('../../shared');


module.exports = [
  // /shift admin add/remove-time modal submit
  {
    match: (interaction) => interaction.customId.startsWith('shift_admin_modal_'),
    async handle(interaction) {
      const rest = interaction.customId.replace('shift_admin_modal_', ''); // action_targetId_invokerId
      const [action, targetId, invokerId] = rest.split('_');

      if (interaction.user.id !== invokerId) {
        return interaction.reply({ content: 'This isn\'t your panel.', flags: MessageFlags.Ephemeral });
      }

      const minutesRaw = interaction.fields.getTextInputValue('minutes').trim();
      const minutes = parseInt(minutesRaw, 10);
      if (!Number.isInteger(minutes) || minutes <= 0) {
        return interaction.reply({ content: 'Minutes must be a whole number greater than 0.', flags: MessageFlags.Ephemeral });
      }
      const reason = interaction.fields.getTextInputValue('reason')?.trim() || null;
      const deltaMs = action === 'add' ? minutes * 60000 : -minutes * 60000;

      await interaction.deferUpdate();
      await shifts.adjustTime(interaction.guild, { discordId: targetId, deltaMs, adjustedBy: interaction.user.id, reason });

      const panel = await shifts.buildAdminPanel(interaction.guild, targetId, invokerId);
      await interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });
      await interaction.followUp({
        content: `<a:checkmark:1482036290022015014> ${action === 'add' ? 'Added' : 'Removed'} ${shifts.formatDuration(minutes * 60000)} ${action === 'add' ? 'to' : 'from'} <@${targetId}>'s weekly total.${reason ? ` Reason: ${reason}` : ''}`,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
      }).catch(() => null);
      return;
      return CONTINUE;
    }
  },
];