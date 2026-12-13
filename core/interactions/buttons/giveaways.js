// Button handlers: giveaways.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { Giveaway, MessageFlags } = require('../../shared');


module.exports = [
  // ── Giveaway buttons ────────────────────────────────────────────────────
  {
    match: (interaction) => interaction.customId.startsWith('giveaway_'),
    async handle(interaction) {
      const action = interaction.customId.split('_')[1];
      const gData = await Giveaway.findOne({ messageId: interaction.message.id });
      if (!gData) return interaction.reply({ content: 'Data cache mismatch for giveaway message block.', flags: [MessageFlags.Ephemeral] });

      if (action === 'join') {
        if (gData.ended) {
          return interaction.reply({ content: '<:clock_var_2:1515840425628270653> This giveaway has already concluded.', flags: [MessageFlags.Ephemeral] });
        }

        try {
          const userIdx = gData.entries.indexOf(interaction.user.id);
          if (userIdx > -1) gData.entries.splice(userIdx, 1);
          else gData.entries.push(interaction.user.id);
          await gData.save();

          const unixEnd = Math.floor(new Date(gData.endTime).getTime() / 1000);
          const hostMention  = gData.hostId ? `<@${gData.hostId}>` : interaction.user.toString();
          const pingContent  = gData.pingContent || 'None Specified';
          const giveawayId   = `GWAY-${gData.messageId.substring(0, 8).toUpperCase()}`;

          const { buildGiveawayContainer } = require('../../../commands/giveaway');
          const container = buildGiveawayContainer({
            prize:       gData.prize,
            hostMention,
            pingContent,
            entries:     gData.entries.length,
            winners:     gData.winnerCount,
            unixEnd,
            giveawayId
          });

          await interaction.update({
            components: [container],
            flags: MessageFlags.IsComponentsV2
          });
        } catch (err) {
          console.error('Giveaway join update fault:', err);
          if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({
              content: 'Your entry was saved but the message failed to refresh. Try again if this persists.',
              flags: [MessageFlags.Ephemeral]
            }).catch(() => null);
          }
        }
      }

      if (action === 'odds') {
        const active = gData.entries.length;
        if (active === 0 || !gData.entries.includes(interaction.user.id)) {
          return interaction.reply({ content: 'Join the pool first to trace dynamic calculation odds.', flags: [MessageFlags.Ephemeral] });
        }
        const odds = ((gData.winnerCount / active) * 100).toFixed(2);
        return interaction.reply({ content: `Your relative win percentage rate: \`${odds > 100 ? '100.00' : odds}%\``, flags: [MessageFlags.Ephemeral] });
      }
      return CONTINUE;
    }
  },
];