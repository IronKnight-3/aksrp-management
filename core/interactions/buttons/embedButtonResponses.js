const { MessageFlags } = require('discord.js');
const EmbedMenuResponse = require('../../../models/EmbedMenuResponse');

module.exports = [
  {
    match: (interaction) => true,
    async handle(interaction) {
      try { await interaction.deferReply({ flags: MessageFlags.Ephemeral }); } catch { return; }
      try {
        if (!interaction.guildId) { await interaction.deleteReply().catch(() => null); return; }
        const doc = await EmbedMenuResponse.findOne({ guildId: interaction.guildId, customId: interaction.customId }).lean().catch(() => null);
        const comps = doc?.responses?._button;
        console.log('[embedBtn] customId=', interaction.customId, 'doc=', !!doc, 'type=', doc?.type, 'hasComps=', !!comps?.length);
        if (!comps || !comps.length) {
          await interaction.editReply({ content: 'No response is configured for this button.', flags: MessageFlags.Ephemeral }).catch(() => null);
          return;
        }
        await interaction.editReply({
          components: comps,
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] },
        }).catch((e) => console.error('[embedBtn] editReply failed:', e.message));
      } catch (e) {
        console.error('[embedBtn] error:', e.message);
        await interaction.editReply({ content: 'Something went wrong.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
    },
  },
];
