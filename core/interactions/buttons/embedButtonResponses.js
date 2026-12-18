const { MessageFlags } = require('discord.js');
const EmbedMenuResponse = require('../../../models/EmbedMenuResponse');

module.exports = [
  {
    match: (interaction) => true,
    async handle(interaction) {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      try {
        if (!interaction.guildId) { await interaction.deleteReply().catch(() => null); return; }
        const doc = await EmbedMenuResponse.findOne({ guildId: interaction.guildId, customId: interaction.customId, type: 'button' }).lean().catch(() => null);
        const comps = doc?.responses?._button;
        if (!comps || !comps.length) { await interaction.deleteReply().catch(() => null); return; }
        await interaction.editReply({
          components: comps,
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] },
        }).catch(() => null);
      } catch {
        await interaction.deleteReply().catch(() => null);
      }
    },
  },
];
