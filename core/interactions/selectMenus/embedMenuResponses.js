// Generic select-menu handler for Embed Editor menus: when an option has
// an "On select, show a message" response saved by the dashboard (keyed by
// the menu's Custom ID + option value), reply with that stored V2 message.
// Registered LAST in selectMenuHandlers — every specific handler gets first
// crack; this only fires when nothing above claimed the interaction.
const { MessageFlags } = require('discord.js');
const EmbedMenuResponse = require('../../../models/EmbedMenuResponse');

module.exports = [
  {
    match: () => true,
    async handle(interaction) {
      const deny = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => null);
      try {
        if (!interaction.guildId) return deny('This menu only works in the server.');
        const doc = await EmbedMenuResponse.findOne({ guildId: interaction.guildId, customId: interaction.customId }).lean().catch(() => null);
        const value = interaction.values?.[0];
        const comps = doc && value ? doc.responses?.[value] : null;
        if (!comps || !comps.length) return deny('Nothing is configured for that option.');
        return interaction.reply({
          components: comps,
          flags: MessageFlags.IsComponentsV2 | (doc.ephemeral === false ? 0 : MessageFlags.Ephemeral),
          allowedMentions: { parse: [] },
        }).catch(() => null);
      } catch {
        return deny('Something went wrong showing that.');
      }
    },
  },
];
