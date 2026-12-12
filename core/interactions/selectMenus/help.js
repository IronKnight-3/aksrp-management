// Select menu handlers: /help menu.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, denyMissingPermission, denyMissingRole } = require('../../shared');


module.exports = [
  // /help category dropdown
  {
    match: (interaction) => interaction.customId.startsWith('help_category_'),
    async handle(interaction) {
      try {
        const ownerId = interaction.customId.split('_')[2];
        if (interaction.user.id !== ownerId) {
          return await interaction.reply({
            content: 'Only the person who ran `/help` can use this menu.',
            flags: MessageFlags.Ephemeral
          });
        }

        const { buildCategoryContainer, CATEGORIES, canAccessCategory, categoryAccessDenial } = require('../../../commands/help');
        const selectedKey = interaction.values[0];
        const selectedCategory = CATEGORIES[selectedKey];

        if (!selectedCategory) {
          return await interaction.reply({ content: 'That category could not be found.', flags: MessageFlags.Ephemeral });
        }

        // Re-check access at click time — the menu was already filtered to
        // what the user could see when /help ran, but roles can change
        // between then and now (or the message could sit open a while).
        if (!canAccessCategory(interaction.member, selectedCategory)) {
          const denial = categoryAccessDenial(selectedCategory);
          if (denial?.kind === 'permission') {
            return denyMissingPermission(interaction, denial.label);
          }
          return denyMissingRole(interaction, denial?.roleId);
        }

        const categoryContainer = buildCategoryContainer(selectedKey);

        return await interaction.reply({
          components: [categoryContainer],
          flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2]
        });
      } catch (err) {
        console.error('help_category select menu fault:', err);
        if (!interaction.replied && !interaction.deferred) {
          return interaction.reply({
            content: `Something went wrong loading that category: \`${err.message}\``,
            flags: MessageFlags.Ephemeral
          }).catch(() => null);
        }
      }
      return CONTINUE;
    }
  },
];