// Button handlers: embed builder.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, client } = require('../../shared');


module.exports = [
  // ── FEATURE: JSON Button Sub-Embed Delivery ─────────────────────────────
  {
    match: (interaction) => interaction.customId.startsWith('json_btn_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const buttonIndex = parseInt(interaction.customId.split('_')[2]);
      const cachedButtons = client.jsonButtonCache ? Array.from(client.jsonButtonCache.values()).pop() : null;
      
      if (!cachedButtons || !cachedButtons[buttonIndex]) {
        return await interaction.followUp({ content: '<a:xmark:1482372774684000306> **Error:** This dynamic button execution session has expired.', flags: MessageFlags.Ephemeral });
      }

      const targetedButtonData = cachedButtons[buttonIndex];

      if (targetedButtonData.on_click_embed) {
        return await interaction.followUp({ embeds: [targetedButtonData.on_click_embed], flags: MessageFlags.Ephemeral });
      } else {
        return await interaction.followUp({ content: targetedButtonData.on_click_text || '<a:checkmark:1482036290022015014> Interaction completed.', flags: MessageFlags.Ephemeral });
      }
      return CONTINUE;
    }
  },
];