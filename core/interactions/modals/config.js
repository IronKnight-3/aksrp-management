// Modal handlers: /config menus.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags } = require('../../shared');


module.exports = [
  // /config settings-set modal submit
  {
    match: (interaction) => interaction.customId.startsWith('config_settings_modal_'),
    async handle(interaction) {
      try {
        const key = interaction.customId.replace('config_settings_modal_', '');
        const { setSetting } = require('../../../utils/guildConfig');
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const value = interaction.fields.getTextInputValue('value')?.trim();
        await setSetting(interaction.guild.id, key, value || null, interaction.user.id);
        return interaction.editReply({ content: `<a:checkmark:1482036290022015014> Setting saved.` });
      } catch (err) {
        console.error('[Config] Failed to save setting:', err);
        return interaction.editReply({ content: 'Something went wrong saving that — try again.' }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // /config template-edit modal submit — save the edited fields
  {
    match: (interaction) => interaction.customId.startsWith('config_template_modal_'),
    async handle(interaction) {
      try {
        const templateKey = interaction.customId.replace('config_template_modal_', '');
        const { TEMPLATE_DEFINITIONS } = require('../../../utils/templates');
        const { setTemplate, getTemplate } = require('../../../utils/guildConfig');
        const def = TEMPLATE_DEFINITIONS[templateKey];
        if (!def) return interaction.reply({ content: 'Unknown template.', flags: MessageFlags.Ephemeral });

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        // Merge over the existing effective values rather than overwrite
        // wholesale — an empty submitted field means "reset to default"
        // (Discord modals can't distinguish "left blank" from "cleared",
        // so blank is treated as "use the default" here).
        const existing = await getTemplate(interaction.guild.id, templateKey);
        const updated = { ...existing };
        for (const field of def.fields) {
          const value = interaction.fields.getTextInputValue(field.key)?.trim();
          updated[field.key] = value || field.default;
        }

        await setTemplate(interaction.guild.id, templateKey, updated, interaction.user.id);

        return interaction.editReply({
          content: `<a:checkmark:1482036290022015014> **${def.label}** updated. Changes apply the next time it's posted (e.g. re-run \`/ticket setup\` for the ticket panel).`
        });
      } catch (err) {
        console.error('[Config] Failed to save template edit:', err);
        return interaction.editReply({ content: 'Something went wrong saving that — try again.' }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];