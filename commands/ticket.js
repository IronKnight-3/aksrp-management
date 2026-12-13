const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, PermissionFlagsBits } = require('discord.js');
const tickets = require('../utils/tickets');
const Ticket = require('../models/Ticket');
const { denyMissingRole, denyMissingPermission } = require('../utils/permissions');
const { requestConfirmation } = require('../utils/confirm');
const { hasInfractionAccess } = require('../utils/infractions');
const { HIGH_RANK_ROLE_ID } = require('../utils/ranks');

function statusContainer(accentColor, title, body) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}\n${body}`));
}

async function resolveStaffTicket(interaction) {
  const ticket = await tickets.getTicketForChannel(interaction.guild.id, interaction.channel.id);
  if (!ticket) {
    return { ticket: null, denial: statusContainer(0xED4245, '<a:xmark:1482372774684000306> Not A Ticket Channel', '> This command can only be used inside an open ticket channel.') };
  }
  if (!tickets.hasTicketAccess(interaction.member, ticket.typeKey)) {
    return { ticket: null, denial: null, missingRoleId: tickets.TICKET_TYPES[ticket.typeKey]?.roleId };
  }
  return { ticket };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ticket')
    .setDescription('Manage the ticket system.')
    .addSubcommand(sub => sub.setName('panel').setDescription('Post (or refresh) the ticket panel in the configured panel channel.'))
    .addSubcommand(sub =>
      sub.setName('close')
        .setDescription('Immediately close this ticket.')
        .addStringOption(o => o.setName('reason').setDescription('Reason for closing').setRequired(false)))
    .addSubcommand(sub =>
      sub.setName('closerequest')
        .setDescription('Schedule this ticket to close after a delay, with a cancel option.')
        .addStringOption(o => o.setName('reason').setDescription('Reason for closing').setRequired(false))
        .addIntegerOption(o => o.setName('delay').setDescription('Minutes until this closes (default 10)').setRequired(false).setMinValue(1).setMaxValue(10080)))
    .addSubcommand(sub =>
      sub.setName('add')
        .setDescription('Add a user to this ticket.')
        .addUserOption(o => o.setName('user').setDescription('The user to add').setRequired(true)))
    .addSubcommand(sub =>
      sub.setName('remove')
        .setDescription('Remove a user from this ticket.')
        .addUserOption(o => o.setName('user').setDescription('The user to remove').setRequired(true)))
    .addSubcommand(sub =>
      sub.setName('escalate')
        .setDescription('Move this ticket to a different support category.')
        .addStringOption(o =>
          o.setName('type')
            .setDescription('The ticket type to escalate to')
            .setRequired(true)
            .addChoices(
              { name: 'General Support', value: 'general' },
              { name: 'High Rank Support', value: 'highrank' },
              { name: 'Partnership Requests', value: 'partnership' },
              { name: 'Management Support', value: 'management' },
              { name: 'Directive Support', value: 'directive' }
            ))
        .addStringOption(o => o.setName('reason').setDescription('Reason for escalating').setRequired(false)))
    .addSubcommand(sub => sub.setName('wipe').setDescription('Permanently delete ALL ticket data from the database. Admin only.'))
    .addSubcommand(sub => sub.setName('override-inactivity').setDescription('High Rank+: toggle the automatic inactivity close for THIS ticket on or off.'))
    .addSubcommandGroup(group =>
      group.setName('blacklist')
        .setDescription('Manage the ticket system blacklist.')
        .addSubcommand(sub =>
          sub.setName('add')
            .setDescription('Blacklist a user from opening tickets.')
            .addUserOption(o => o.setName('user').setDescription('The user to blacklist').setRequired(true))
            .addStringOption(o => o.setName('reason').setDescription('Reason').setRequired(false)))
        .addSubcommand(sub =>
          sub.setName('remove')
            .setDescription('Remove a user from the ticket blacklist.')
            .addUserOption(o => o.setName('user').setDescription('The user to unblacklist').setRequired(true)))
        .addSubcommand(sub => sub.setName('list').setDescription('View everyone currently blacklisted.'))),

  async execute(interaction) {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();

    if (group === 'blacklist') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingPermission(interaction, 'Administrator');
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      if (sub === 'add') {
        const target = interaction.options.getUser('user');
        const reason = interaction.options.getString('reason');
        const result = await tickets.addToBlacklist(interaction.guild.id, target.id, reason, interaction.user.id);
        return interaction.editReply({
          components: [result.ok
            ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Blacklisted', `> <@${target.id}> can no longer open tickets.` + (reason ? `\n> **Reason:** ${reason}` : ''))
            : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] }
        });
      }

      if (sub === 'remove') {
        const target = interaction.options.getUser('user');
        const result = await tickets.removeFromBlacklist(interaction.guild.id, target.id);
        return interaction.editReply({
          components: [result.ok
            ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Removed', `> <@${target.id}> can open tickets again.`)
            : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
          flags: MessageFlags.IsComponentsV2
        });
      }

      if (sub === 'list') {
        const entries = await tickets.listBlacklist(interaction.guild.id);
        if (entries.length === 0) {
          return interaction.editReply({ components: [statusContainer(0x5865F2, '<:document:1515840428996562946> Ticket Blacklist', '> Nobody is currently blacklisted.')], flags: MessageFlags.IsComponentsV2 });
        }
        const lines = entries.map(e => `- <@${e.discordId}>${e.reason ? ` - ${e.reason}` : ''}`).join('\n');
        return interaction.editReply({ components: [statusContainer(0x5865F2, '<:document:1515840428996562946> Ticket Blacklist', lines)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      }
    }

    if (sub === 'panel') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingPermission(interaction, 'Administrator');
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const channel = await interaction.guild.channels.fetch(tickets.PANEL_CHANNEL_ID).catch(err => {
        console.error('[Tickets] Failed to fetch panel channel:', err.message);
        return null;
      });

      if (!channel) {
        return interaction.editReply({ components: [statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> Could not fetch panel channel (\`${tickets.PANEL_CHANNEL_ID}\`).`)], flags: MessageFlags.IsComponentsV2 });
      }

      const { container, files } = await tickets.buildPanelContainer(interaction.guild);
      const sent = await channel.send({ components: [container], files, flags: MessageFlags.IsComponentsV2 }).catch(err => {
        console.error('[Tickets] Failed to post panel:', err.message);
        return null;
      });

      if (!sent) {
        return interaction.editReply({ components: [statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', '> Failed to post panel - check console for error.')], flags: MessageFlags.IsComponentsV2 });
      }

      return interaction.editReply({ components: [statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Posted', `> Panel posted in <#${tickets.PANEL_CHANNEL_ID}>.`)], flags: MessageFlags.IsComponentsV2 });
    }

    if (sub === 'wipe') {
      if (!interaction.member.permissions.has(PermissionFlagsBits.Administrator) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingPermission(interaction, 'Administrator');
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const ticketCount = await Ticket.countDocuments({ guildId: interaction.guild.id });

      const confirmed = await requestConfirmation(interaction, {
        title: 'Wipe All Ticket Data?',
        body: [
          `This permanently deletes **${ticketCount}** ticket record(s) and resets ticket number counter for this server. This cannot be undone.`,
          `-# This does NOT delete any open ticket channels - only database records. Any currently open ticket channels will be left behind, untracked, with non-functional buttons.`
        ].join('\n'),
        confirmLabel: 'Wipe Everything'
      });
      if (!confirmed) return;

      const result = await tickets.wipeAllTicketData(interaction.guild.id);
      return interaction.editReply({
        components: [statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Ticket Data Wiped', `> Deleted **${result.deletedTickets}** ticket record(s) and reset counter.`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (sub === 'override-inactivity') {
      if (!hasInfractionAccess(interaction.member)) {
        return denyMissingRole(interaction, HIGH_RANK_ROLE_ID);
      }
      const overrideTicket = await tickets.getTicketForChannel(interaction.guild.id, interaction.channel.id);
      if (!overrideTicket) {
        return interaction.reply({
          components: [statusContainer(0xED4245, '<a:xmark:1482372774684000306> Not A Ticket Channel', '> This command can only be used inside an open ticket channel.')],
          flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
        });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const enable = !overrideTicket.inactivityOverride;
      await tickets.setInactivityOverride(interaction.guild, overrideTicket, enable, interaction.user.id);
      return interaction.editReply({
        components: [statusContainer(0x57F287, '<a:checkmark:1482036290022015014> ' + (enable ? 'Auto-Close Disabled' : 'Auto-Close Re-Enabled'),
          enable
            ? `> Ticket #${overrideTicket.ticketNumber} will no longer close automatically for inactivity. Run this command again to turn it back on.`
            : `> Ticket #${overrideTicket.ticketNumber} will close automatically again after ${Math.round(tickets.AUTO_CLOSE_INACTIVITY_MS / 86400000)} days of inactivity (timer restarted).`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    const { ticket, denial, missingRoleId } = await resolveStaffTicket(interaction);
    if (denial) {
      return interaction.reply({ components: [denial], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    if (!ticket) {
      return denyMissingRole(interaction, missingRoleId);
    }

    if (sub === 'escalate') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const newTypeKey = interaction.options.getString('type');
      const reason = interaction.options.getString('reason');

      const result = await tickets.escalateTicket(interaction.guild, ticket, newTypeKey, interaction.user.id, reason);
      return interaction.editReply({
        components: [result.ok
          ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Ticket Escalated', `> Moved to **${tickets.TICKET_TYPES[newTypeKey]?.label || newTypeKey}**.`)
          : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (sub === 'close') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reason = interaction.options.getString('reason');

      const confirmed = await requestConfirmation(interaction, {
        title: 'Close This Ticket?',
        body: `This closes ticket #${ticket.ticketNumber} immediately and deletes channel shortly after.` + (reason ? `\n> **Reason:** ${reason}` : ''),
        confirmLabel: 'Close Now'
      });
      if (!confirmed) return;

      const result = await tickets.closeTicket(interaction.client, interaction.guild, ticket._id, interaction.user.id, reason);
      return interaction.editReply({
        components: [result.ok
          ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Ticket Closed', '> This channel will be deleted shortly.')
          : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (sub === 'closerequest') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reason = interaction.options.getString('reason');
      const delay = interaction.options.getInteger('delay') ?? 10;
      const result = await tickets.scheduleCloseRequest(interaction.guild, ticket, interaction.user.id, reason, delay);
      return interaction.editReply({
        components: [result.ok
          ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> Close Scheduled', `> This ticket will close in ${delay} minute${delay === 1 ? '' : 's'} unless cancelled.`)
          : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (sub === 'add') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const target = interaction.options.getUser('user');
      const result = await tickets.addUserToTicket(interaction.guild, ticket, target.id, interaction.user.id);
      return interaction.editReply({
        components: [result.ok
          ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> User Added', `> <@${target.id}> can now view and send messages here.`)
          : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
      });
    }

    if (sub === 'remove') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const targetUser = interaction.options.getUser('user');
      const result = await tickets.removeUserFromTicket(interaction.guild, ticket, targetUser.id, interaction.user.id);
      return interaction.editReply({
        components: [result.ok
          ? statusContainer(0x57F287, '<a:checkmark:1482036290022015014> User Removed', `> <@${targetUser.id}> no longer has access to this ticket.`)
          : statusContainer(0xED4245, '<a:xmark:1482372774684000306> Failed', `> ${result.error}`)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
      });
    }
  }
};