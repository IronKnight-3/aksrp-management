// Modal handlers: ER:LC.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags } = require('../../shared');


module.exports = [
  // ER:LC command modal submit -> sends the actual command to the game server
  {
    match: (interaction) => interaction.customId.startsWith('erlc_modal_'),
    async handle(interaction) {
      try {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const cmdKey = interaction.customId.replace('erlc_modal_', '');
        const { ERLC_COMMANDS, buildResultContainer, requireErlcCommandAccess } = require('../../../commands/erlc-command');
        const { sendCommand } = require('../../../utils/erlc');

        const cmdDef = ERLC_COMMANDS[cmdKey];
        if (!cmdDef) return interaction.editReply({ content: 'Unknown command.' });

        // Configured /config tier OR Management Team-or-higher on the
        // ranks ladder (same gate as the slash command itself).
        if (!(await requireErlcCommandAccess(interaction, cmdDef.tier))) return;

        const inputValue = interaction.fields.getTextInputValue('erlc_input_value');
        const command = `${cmdDef.erlcPrefix} ${inputValue}`;

        try {
          const result = await sendCommand(interaction.guild.id, command);
          return interaction.editReply({
            components: [buildResultContainer({ success: true, command, message: result?.message })],
            flags: MessageFlags.IsComponentsV2
          });
        } catch (err) {
          return interaction.editReply({
            components: [buildResultContainer({ success: false, command, error: err.message })],
            flags: MessageFlags.IsComponentsV2
          });
        }
      } catch (err) {
        console.error('erlc_modal fault:', err);
        return interaction.editReply({ content: `Something went wrong: \`${err.message}\`` }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];