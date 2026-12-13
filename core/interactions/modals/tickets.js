// Modal handlers: ticket system.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ContainerBuilder, MessageFlags, TextDisplayBuilder, Ticket, ticketAi, tickets } = require('../../shared');


module.exports = [
  // Ticket panel dropdown -> opening modal submit
  // Staff "Close request" button -> scheduled-close modal submit
  {
    match: (interaction) => interaction.customId.startsWith('ticket_reqclose_modal_'),
    async handle(interaction) {
      const ticketId = interaction.customId.replace('ticket_reqclose_modal_', '');
      const ticket = await Ticket.findById(ticketId).catch(() => null);
      if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const delayRaw = interaction.fields.getTextInputValue('delay');
      const reason = interaction.fields.getTextInputValue('reason') || null;
      let delay = parseInt(delayRaw, 10);
      if (!Number.isInteger(delay) || delay <= 0) delay = 10;

      const result = await tickets.scheduleCloseRequest(interaction.guild, ticket, interaction.user.id, reason, delay);
      return interaction.editReply({
        content: result.ok
          ? `<a:checkmark:1482036290022015014> This ticket will close in ${delay} minute${delay === 1 ? '' : 's'} unless cancelled.`
          : `<a:xmark:1482372774684000306> ${result.error}`
      });
      return CONTINUE;
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('ticket_openmodal_'),
    async handle(interaction) {
      const typeKey = interaction.customId.replace('ticket_openmodal_', '');
      const type = tickets.TICKET_TYPES[typeKey];
      if (!type) {
        return interaction.reply({ content: 'Unknown ticket type.', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      let modalAnswers;
      try {
        modalAnswers = typeKey === 'partnership'
          ? {
              advertisement: interaction.fields.getTextInputValue('advertisement'),
              memberCount: interaction.fields.getTextInputValue('memberCount')
            }
          : { description: interaction.fields.getTextInputValue('description') };
      } catch (err) {
        console.error('[Tickets] Failed to read modal fields:', err);
        return interaction.editReply({
          components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent('<a:xmark:1482372774684000306> Something went wrong reading your answers - try again.'))],
          flags: MessageFlags.IsComponentsV2
        });
      }

      // Loading state while the channel/overwrites/opening message get set
      // up - this same message gets edited to the final result below.
      await interaction.editReply({
        components: [new ContainerBuilder().addTextDisplayComponents(
          new TextDisplayBuilder().setContent('<a:loading:1515849182207017020> Creating ticket channel...')
        )],
        flags: MessageFlags.IsComponentsV2
      });

      const result = await tickets.openTicket(interaction.guild, interaction.member, typeKey, modalAnswers);
      if (!result.ok) {
        return interaction.editReply({
          components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`<a:xmark:1482372774684000306> ${result.error}`))],
          flags: MessageFlags.IsComponentsV2
        });
      }

      if (type.aiFirst) {
        ticketAi.handleGeneralSupportAi(interaction.guild, result.channel, result.ticket)
          .catch(err => console.error('[TicketAI] handleGeneralSupportAi fault:', err));
      }

      return interaction.editReply({
        components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`<a:checkmark:1482036290022015014> Ticket opened: <#${result.channel.id}>`))],
        flags: MessageFlags.IsComponentsV2
      });
      return CONTINUE;
    }
  },
];