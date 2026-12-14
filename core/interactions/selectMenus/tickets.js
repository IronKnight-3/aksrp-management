// Select menu handlers: ticket system.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, tickets } = require('../../shared');


module.exports = [
  // Ticket panel dropdown -> pops the opening modal for the chosen type
  {
    match: (interaction) => interaction.customId === 'ticket_panel_select',
    async handle(interaction) {
      try {
        const typeKey = interaction.values[0];
        if (!tickets.TICKET_TYPES[typeKey] || tickets.TICKET_TYPES[typeKey].panelHidden) {
          return interaction.reply({ content: 'Unknown ticket type.', flags: MessageFlags.Ephemeral });
        }

        // Bot Control: refuse disabled ticket types instantly (the panel marks them "Disabled").
        try {
          const { getBotControl } = require('../../../utils/botControl');
          const control = await getBotControl(interaction.guild.id).catch(() => null);
          if (control && Array.isArray(control.disabledTicketTypes) && control.disabledTicketTypes.includes(typeKey)) {
            return interaction.reply({ content: '<a:xmark:1482372774684000306> This ticket type is currently disabled. Please choose another category.', flags: MessageFlags.Ephemeral });
          }
        } catch {}

                const blacklisted = await tickets.isBlacklisted(interaction.guild.id, interaction.user.id);
        if (blacklisted) {
          return interaction.reply({ content: '<a:xmark:1482372774684000306> You are blacklisted from the ticket system.', flags: MessageFlags.Ephemeral });
        }

        return interaction.showModal(tickets.buildOpenModal(typeKey));
      } catch (err) {
        console.error('[Tickets] Failed to show open modal:', err);
        return interaction.reply({ content: 'Something went wrong opening that form - try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];