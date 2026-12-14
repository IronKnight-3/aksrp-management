// Select menu handlers: ticket system.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, tickets } = require('../../shared');
const { ContainerBuilder, TextDisplayBuilder } = require('discord.js');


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

        // Bot Control: refuse disabled ticket types instantly with a
        // ComponentsV2 card (the dropdown itself labels them "(Disabled)").
        try {
          const { getBotControl } = require('../../../utils/botControl');
          const control = await getBotControl(interaction.guild.id).catch(() => null);
          const disabledList = Array.isArray(control?.disabledTicketTypes) ? control.disabledTicketTypes : [];
          const systemOff = Array.isArray(control?.disabledSystems) && control.disabledSystems.includes('tickets');
          if (systemOff || disabledList.includes(typeKey)) {
            const typeLabel = tickets.TICKET_TYPES[typeKey]?.label || typeKey;
            const body = systemOff
              ? 'The ticket system is currently **disabled**. Please check back later.'
              : `The **${typeLabel}** ticket type is currently **disabled**.\nPlease choose another category from the dropdown.`;
            const container = new ContainerBuilder()
              .setAccentColor(0xf43f5e)
              .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Ticket type unavailable\n${body}`));
            return interaction.reply({ components: [container], flags: MessageFlags.Ephemeral | MessageFlags.IsComponentsV2 });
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