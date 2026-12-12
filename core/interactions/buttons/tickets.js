// Button handlers: ticket system.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, ModalBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle, Ticket, client, denyMissingRole, requestConfirmation, ticketAi, tickets } = require('../../shared');

module.exports = [
  {
    match: (interaction) => interaction.customId.startsWith('ticket_'),
    async handle(interaction) {
      try {
        if (interaction.customId.startsWith('ticket_claim_')) {
          const ticketId = interaction.customId.replace('ticket_claim_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

          if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
            return denyMissingRole(interaction, tickets.TICKET_TYPES[ticket.typeKey]?.roleId);
          }

          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const result = await tickets.claimTicket(interaction.guild, ticketId, interaction.user.id);
          return interaction.editReply({
            content: result.ok ? `<a:checkmark:1482036290022015014> You claimed this ticket.` : `<a:xmark:1482372774684000306> ${result.error}`,
            allowedMentions: { parse: [] }
          });
        }

        if (interaction.customId.startsWith('ticket_unclaim_')) {
          const ticketId = interaction.customId.replace('ticket_unclaim_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

          if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
            return denyMissingRole(interaction, tickets.TICKET_TYPES[ticket.typeKey]?.roleId);
          }

          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const result = await tickets.unclaimTicket(interaction.guild, ticketId, interaction.user.id);
          return interaction.editReply({
            content: result.ok ? `<a:checkmark:1482036290022015014> You unclaimed this ticket.` : `<a:xmark:1482372774684000306> ${result.error}`,
            allowedMentions: { parse: [] }
          });
        }

        if (interaction.customId.startsWith('ticket_speakaccept_') || interaction.customId.startsWith('ticket_speakdeny_')) {
          const approve = interaction.customId.startsWith('ticket_speakaccept_');
          const rest = interaction.customId.replace(approve ? 'ticket_speakaccept_' : 'ticket_speakdeny_', '');
          const [ticketId, requesterId] = rest.split('_');

          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });
          if (interaction.user.id !== ticket.claimedBy) {
            return interaction.reply({ content: 'Only the staff member who claimed this ticket can respond to this.', flags: MessageFlags.Ephemeral });
          }

          await interaction.deferUpdate();
          await tickets.resolveSpeakRequest(interaction.guild, ticketId, requesterId, approve);
          await interaction.message.edit({
            components: [new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(`${approve ? '<a:checkmark:1482036290022015014> Allowed' : '<a:xmark:1482372774684000306> Denied'} — <@${requesterId}> ${approve ? 'can now speak in this ticket.' : 'was not granted access.'}`)
            )],
            flags: MessageFlags.IsComponentsV2
          }).catch(() => null);
          return;
        }

        if (interaction.customId.startsWith('ticket_speak_')) {
          const ticketId = interaction.customId.replace('ticket_speak_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

          if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
            return denyMissingRole(interaction, tickets.TICKET_TYPES[ticket.typeKey]?.roleId);
          }

          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const result = await tickets.requestToSpeak(interaction.guild, ticketId, interaction.user.id);
          return interaction.editReply({ content: result.ok ? 'Request sent to the claimer.' : `<a:xmark:1482372774684000306> ${result.error}` });
        }

        if (interaction.customId.startsWith('ticket_reqclose_')) {
          const ticketId = interaction.customId.replace('ticket_reqclose_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

          if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
            return denyMissingRole(interaction, tickets.TICKET_TYPES[ticket.typeKey]?.roleId);
          }

          const modal = new ModalBuilder().setCustomId(`ticket_reqclose_modal_${ticketId}`).setTitle('Schedule Ticket Close');
          const delayInput = new TextInputBuilder()
            .setCustomId('delay')
            .setLabel('Minutes until close (default 10)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('10')
            .setRequired(false);
          const reasonInput = new TextInputBuilder()
            .setCustomId('reason')
            .setLabel('Reason (optional)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false);
          modal.addComponents(
            new ActionRowBuilder().addComponents(delayInput),
            new ActionRowBuilder().addComponents(reasonInput)
          );
          return interaction.showModal(modal);
        }

        if (interaction.customId.startsWith('ticket_close_')) {
          const ticketId = interaction.customId.replace('ticket_close_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

          if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
            return denyMissingRole(interaction, tickets.TICKET_TYPES[ticket.typeKey]?.roleId);
          }

          await interaction.deferReply({ flags: MessageFlags.Ephemeral });

          const confirmed = await requestConfirmation(interaction, {
            title: 'Close This Ticket?',
            body: `This closes ticket #${ticket.ticketNumber} immediately and deletes the channel shortly after.`,
            confirmLabel: 'Close Now'
          });
          if (!confirmed) return;

          const result = await tickets.closeTicket(client, interaction.guild, ticketId, interaction.user.id);
          return interaction.editReply({
            components: [new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(result.ok
                ? `<a:checkmark:1482036290022015014> Ticket closed.`
                : `<a:xmark:1482372774684000306> ${result.error}`)
            )],
            flags: MessageFlags.IsComponentsV2
          });
        }

        if (interaction.customId.startsWith('ticket_closeapprove_')) {
          const ticketId = interaction.customId.replace('ticket_closeapprove_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });
          if (interaction.user.id !== ticket.openerId) {
            return interaction.reply({ content: 'Only the ticket opener can approve this.', flags: MessageFlags.Ephemeral });
          }
          if (ticket.restrictedOpener) {
            return interaction.reply({ content: 'This ticket is part of a staff investigation — only staff can close it.', flags: MessageFlags.Ephemeral });
          }

          await interaction.deferUpdate();
          const reason = ticket.scheduledCloseReason
            ? `${ticket.scheduledCloseReason} (approved early by opener)`
            : 'Approved early by opener.';
          const result = await tickets.closeTicket(client, interaction.guild, ticketId, ticket.openerId, reason);
          await interaction.message.edit({
            components: [new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(result.ok
                ? `<a:checkmark:1482036290022015014> <@${ticket.openerId}> approved the close — this ticket is now closing.`
                : `<a:xmark:1482372774684000306> ${result.error}`)
            )],
            flags: MessageFlags.IsComponentsV2
          }).catch(() => null);
          return;
        }

        if (interaction.customId.startsWith('ticket_closedeny_')) {
          const ticketId = interaction.customId.replace('ticket_closedeny_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });
          if (interaction.user.id !== ticket.openerId) {
            return interaction.reply({ content: 'Only the ticket opener can deny this.', flags: MessageFlags.Ephemeral });
          }
          if (ticket.restrictedOpener) {
            return interaction.reply({ content: 'This ticket is part of a staff investigation — only staff can manage it.', flags: MessageFlags.Ephemeral });
          }

          await interaction.deferUpdate();
          const result = await tickets.cancelScheduledClose(ticket, interaction.user.id);
          await interaction.message.edit({
            components: [new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(result.ok
                ? `<a:xmark:1482372774684000306> <@${ticket.openerId}> denied the close request — this ticket stays open.`
                : `<a:xmark:1482372774684000306> ${result.error}`)
            )],
            flags: MessageFlags.IsComponentsV2
          }).catch(() => null);
          return;
        }

        if (interaction.customId.startsWith('ticket_cancelclose_')) {
          const ticketId = interaction.customId.replace('ticket_cancelclose_', '');
          const ticket = await Ticket.findById(ticketId).catch(() => null);
          if (!ticket) return interaction.reply({ content: 'Ticket not found.', flags: MessageFlags.Ephemeral });

          if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
            return denyMissingRole(interaction, tickets.TICKET_TYPES[ticket.typeKey]?.roleId);
          }

          await interaction.deferUpdate();
          const result = await tickets.cancelScheduledClose(ticket, interaction.user.id);
          await interaction.message.edit({
            components: [new ContainerBuilder().addTextDisplayComponents(
              new TextDisplayBuilder().setContent(result.ok
                ? `Scheduled close cancelled by staff (<@${interaction.user.id}>).`
                : `<a:xmark:1482372774684000306> ${result.error}`)
            )],
            flags: MessageFlags.IsComponentsV2
          }).catch(() => null);
          return;
        }

        if (interaction.customId.startsWith('ticket_gettranscript_')) {
          const ticketId = interaction.customId.replace('ticket_gettranscript_', '');
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const result = await tickets.sendTranscriptFile(client, ticketId, interaction.user.id);
          return interaction.editReply({ content: result.ok ? 'Sent!' : `<a:xmark:1482372774684000306> ${result.error}` });
        }

        if (interaction.customId.startsWith('ticket_rate_')) {
          const rest = interaction.customId.replace('ticket_rate_', '');
          const [ticketId, ratingStr] = rest.split('_');
          await interaction.deferReply({ flags: MessageFlags.Ephemeral });
          const result = await tickets.rateTicket(client, ticketId, interaction.user.id, parseInt(ratingStr, 10));
          return interaction.editReply({ content: result.ok ? 'Thanks for the feedback!' : `<a:xmark:1482372774684000306> ${result.error}` });
        }

        if (interaction.customId.startsWith('ticket_ai_resolved_') || interaction.customId.startsWith('ticket_ai_notresolved_')) {
          const resolved = interaction.customId.startsWith('ticket_ai_resolved_');
          const ticketId = interaction.customId.replace(resolved ? 'ticket_ai_resolved_' : 'ticket_ai_notresolved_', '');

          await interaction.deferUpdate();
          const result = await ticketAi.handleResolutionButton(client, interaction.guild, interaction.channel, ticketId, resolved, interaction.user.id);

          if (!result.ok) {
            await interaction.followUp({ content: `<a:xmark:1482372774684000306> ${result.error}`, flags: MessageFlags.Ephemeral }).catch(() => null);
            return;
          }

          const disabledRow = new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId('ticket_ai_resolved_done').setLabel('This Resolved My Issue').setStyle(ButtonStyle.Success).setDisabled(true),
            new ButtonBuilder().setCustomId('ticket_ai_notresolved_done').setLabel('I Still Need Help').setStyle(ButtonStyle.Secondary).setDisabled(true)
          );
          const existingContainerJson = interaction.message.components?.[0]?.toJSON?.() ?? interaction.message.components?.[0];
          
          if (existingContainerJson?.components) {
            existingContainerJson.components = existingContainerJson.components.filter(c => c.type !== 1);
            existingContainerJson.components.push(disabledRow.toJSON());
          }
          await interaction.message.edit({
            components: [existingContainerJson],
            flags: MessageFlags.IsComponentsV2
          }).catch(err => console.error(`[TicketAI] Failed to disable resolution buttons for ticket ${ticketId}:`, err));
          return;
        }
      } catch (err) {
        console.error('Ticket button handler fault:', err);
        const payload = { content: 'Something went wrong handling that — check console.', flags: MessageFlags.Ephemeral };
        if (interaction.deferred || interaction.replied) return interaction.editReply(payload).catch(() => null);
        return interaction.reply(payload).catch(() => null);
      }
      return CONTINUE;
    }
  },
];