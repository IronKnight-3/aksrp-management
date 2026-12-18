// Generic button handler for Embed Editor buttons: when a button has an
// "On click, show a message" response saved by the dashboard, reply with
// that stored V2 message. Registered LAST in buttonHandlers - every specific
// handler gets first crack; this only fires when nothing above claimed it.
const { MessageFlags } = require('discord.js');
const EmbedMenuResponse = require('../../../models/EmbedMenuResponse');

module.exports = [
  {
    match: (interaction) => true,
    async handle(interaction) {
      try {
        if (!interaction.guildId) return;
        const doc = await EmbedMenuResponse.findOne({ guildId: interaction.guildId, customId: interaction.customId, type: 'button' }).lean().catch(() => null);
        const comps = doc?.responses?._button;
        if (!comps || !comps.length) return;
        return interaction.reply({
          components: comps,
          flags: MessageFlags.IsComponentsV2 | (doc.ephemeral === false ? 0 : MessageFlags.Ephemeral),
          allowedMentions: { parse: [] },
        }).catch(() => null);
      } catch {
        return;
      }
    },
  },
];
