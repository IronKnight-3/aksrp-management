// Button handlers: Roblox verification.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags } = require('../../shared');


module.exports = [
  // Roblox verification button
  {
    match: (interaction) => interaction.customId === 'roblox_verify_now',
    async handle(interaction) {
      try {
        const { handleVerifyButton } = require('../../../commands/verification');
        return await handleVerifyButton(interaction);
      } catch (err) {
        console.error('roblox_verify_now fault:', err);
        return interaction.reply({ content: `Something went wrong: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Roblox verification: Check Status button (polls the Dock session)
  {
    match: (interaction) => interaction.customId.startsWith('roblox_verify_check_'),
    async handle(interaction) {
      try {
        const { handleVerifyCheckStatus } = require('../../../commands/verification');
        return await handleVerifyCheckStatus(interaction);
      } catch (err) {
        console.error('roblox_verify_check fault:', err);
        return interaction.reply({ content: `Something went wrong: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Roblox verification: Change button on the account-check / confirm screen
  {
    match: (interaction) => interaction.customId === 'roblox_verify_change',
    async handle(interaction) {
      try {
        const { handleVerifyChange } = require('../../../commands/verification');
        return await handleVerifyChange(interaction);
      } catch (err) {
        console.error('roblox_verify_change fault:', err);
        return interaction.reply({ content: `Something went wrong: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Roblox verification: Confirm button on the Confirm/Change screen -
  // this is the only path that actually writes roles/nickname/DB/log
  {
    match: (interaction) => interaction.customId.startsWith('roblox_verify_confirm_'),
    async handle(interaction) {
      try {
        const { handleVerifyConfirm } = require('../../../commands/verification');
        return await handleVerifyConfirm(interaction);
      } catch (err) {
        console.error('roblox_verify_confirm fault:', err);
        return interaction.reply({ content: `Something went wrong: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];