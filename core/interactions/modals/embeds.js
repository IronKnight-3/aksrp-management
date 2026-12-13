// Modal handlers: embed builder.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, client } = require('../../shared');


module.exports = [
  // ── FEATURE: JSON Slash Command Modal Processing Engine ─────────────────
  {
    match: (interaction) => interaction.customId === 'json_embed_modal',
    async handle(interaction) {
      await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });
      const rawJson = interaction.fields.getTextInputValue('json_payload_input');

      try {
        const parsedData = JSON.parse(rawJson);
        
        if (parsedData.components && parsedData.flags === 32768) {
          await interaction.channel.send({
            flags: [MessageFlags.IsComponentsV2],
            allowedMentions: parsedData.allowed_mentions || { parse: [] },
            components: parsedData.components
          });
        } else {
          const payload = {};

          if (parsedData.embed) {
            payload.embeds = [parsedData.embed];
          } else if (parsedData.title || parsedData.description) {
            payload.embeds = [parsedData];
          }

          if (parsedData.buttons && Array.isArray(parsedData.buttons)) {
            const row = new ActionRowBuilder();

            parsedData.buttons.forEach((btn, index) => {
              row.addComponents(
                new ButtonBuilder()
                  .setCustomId(`json_btn_${index}`)
                  .setLabel(btn.label || 'Click Me')
                  .setStyle(ButtonStyle[btn.style] || ButtonStyle.Primary)
              );
            });

            payload.components = [row];
            client.jsonButtonCache = client.jsonButtonCache || new Map();
            client.jsonButtonCache.set(interaction.id, parsedData.buttons);
          }

          await interaction.channel.send(payload);
        }

        return await interaction.followUp({ content: '<a:checkmark:1482036290022015014> Embed sent successfully.', flags: [MessageFlags.Ephemeral] });
      } catch (parseError) {
        return await interaction.followUp({ content: `<a:xmark:1482372774684000306> **Invalid JSON:** \`${parseError.message}\`. Please check your embed data and try again.`, flags: [MessageFlags.Ephemeral] });
      }
      return CONTINUE;
    }
  },
];