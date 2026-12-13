const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const loa = require('../utils/loa');
const shifts = require('../utils/shifts');
const LeaveOfAbsence = require('../models/LeaveOfAbsence');
const { denyMissingRole } = require('../utils/permissions');

function statusContainer(accentColor, title, body) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}\n${body}`));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('loa')
    .setDescription('Request or check your Leave of Absence.')
    .addSubcommand(sub =>
      sub.setName('request')
        .setDescription('Submit a new Leave of Absence request.')
        .addIntegerOption(o => o.setName('days').setDescription(`Duration in days (minimum ${loa.MIN_LOA_DAYS})`).setRequired(true).setMinValue(loa.MIN_LOA_DAYS))
        .addStringOption(o => o.setName('reason').setDescription('Why you need the time off - be specific').setRequired(true)))
    .addSubcommand(sub => sub.setName('status').setDescription('Check your current or pending LOA status.'))
    .addSubcommand(sub => sub.setName('active').setDescription('See everyone currently on or pending an LOA.'))
    .addSubcommand(sub =>
      sub.setName('history')
        .setDescription('View past LOA requests for yourself, or (reviewers) another staff member.')
        .addUserOption(o => o.setName('staff').setDescription('Whose history to view (defaults to you)').setRequired(false)))
    .addSubcommand(sub => sub.setName('manage').setDescription('Open your LOA control panel (status, request, or cancel).')),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'manage') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const panel = await loa.buildManagePanel(interaction.guild, interaction.user.id);
      return interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });
    }

    if (sub === 'status') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const current = await LeaveOfAbsence.findOne(loa.currentLoaFilter(interaction.guild.id, interaction.user.id)).sort({ requestedAt: -1 });

      if (!current) {
        return interaction.editReply({
          components: [statusContainer(0x5865F2, `${loa.LOA_EMOJI} No Active LOA`, '> You have no pending or approved Leave of Absence.')],
          flags: MessageFlags.IsComponentsV2
        });
      }

      return interaction.editReply({
        components: [statusContainer(
          current.status === 'approved' ? 0x57F287 : 0xFEE75C,
          `${loa.LOA_EMOJI} LOA - ${current.status === 'approved' ? 'Approved' : 'Pending Review'}`,
          `> **Duration:** ${current.days} day${current.days === 1 ? '' : 's'}\n` +
          `> **Starts:** ${loa.formatTimestamp(current.startsAt)}\n` +
          `> **Ends:** ${loa.formatTimestamp(current.endsAt)}\n` +
          `> **Reason:** ${current.reason}`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (sub === 'active') {
      if (!interaction.member.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, shifts.SHIFT_ELIGIBLE_ROLE_ID);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const now = new Date();
      const records = await LeaveOfAbsence.find({
        guildId: interaction.guild.id,
        $or: [
          { status: 'pending' },
          { status: 'approved', endsAt: { $gte: now } }
        ]
      }).sort({ startsAt: 1 });

      if (records.length === 0) {
        return interaction.editReply({
          components: [statusContainer(0x5865F2, `${loa.LOA_EMOJI} LOA Calendar`, '> Nobody is currently on or pending an LOA.')],
          flags: MessageFlags.IsComponentsV2
        });
      }

      const approved = records.filter(r => r.status === 'approved');
      const pending = records.filter(r => r.status === 'pending');

      const lines = [];
      if (approved.length) {
        lines.push('**Currently On LOA**');
        lines.push(...approved.map(r => `<@${r.discordId}> - ${loa.formatTimestamp(r.startsAt)} through ${loa.formatTimestamp(r.endsAt)}`));
      }
      if (pending.length) {
        if (lines.length) lines.push('');
        lines.push('**Pending Review**');
        lines.push(...pending.map(r => `<@${r.discordId}> - requested ${loa.formatTimestamp(r.requestedAt)} (${r.days} day${r.days === 1 ? '' : 's'})`));
      }

      return interaction.editReply({
        components: [statusContainer(0x9B59B6, `${loa.LOA_EMOJI} LOA Calendar`, lines.join('\n'))],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (sub === 'history') {
      const target = interaction.options.getUser('staff') || interaction.user;
      if (target.id !== interaction.user.id && !interaction.member.roles.cache.has(loa.LOA_REVIEWER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, loa.LOA_REVIEWER_ROLE_ID);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const records = await LeaveOfAbsence.find({ guildId: interaction.guild.id, discordId: target.id })
        .sort({ requestedAt: -1 })
        .limit(10);

      if (records.length === 0) {
        return interaction.editReply({
          components: [statusContainer(0x5865F2, `${loa.LOA_EMOJI} LOA History`, `> <@${target.id}> has no recorded LOA requests.`)],
          flags: MessageFlags.IsComponentsV2
        });
      }

      const statusLabel = { approved: 'Approved', denied: 'Denied', cancelled: 'Cancelled', pending: 'Pending' };
      const lines = records.map(r => {
        const dateStr = `<t:${Math.floor(r.requestedAt.getTime() / 1000)}:d>`;
        const label = statusLabel[r.status] || r.status;
        const suffix = r.status === 'denied' && r.denyReason ? ` - ${r.denyReason}` : '';
        return `${dateStr} - **${r.days} day${r.days === 1 ? '' : 's'}** - ${label}${suffix}`;
      });

      return interaction.editReply({
        components: [statusContainer(
          0x5865F2,
          `${loa.LOA_EMOJI} LOA History - ${target.username}`,
          `${lines.join('\n')}\n\n-# Showing the ${records.length} most recent record(s).`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    // request
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const days = interaction.options.getInteger('days');
    const reason = interaction.options.getString('reason');

    const result = await loa.submitRequest(interaction.client, interaction.guild, {
      discordId: interaction.user.id, reason, days
    });

    if (!result.ok) {
      return interaction.editReply({
        components: [statusContainer(0xED4245, '<a:xmark:1482372774684000306> Request Not Submitted', `> ${result.error}`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    return interaction.editReply({
      components: [statusContainer(
        0x57F287,
        `${loa.LOA_EMOJI} Request Submitted`,
        `> Your LOA request has been sent to <#${loa.LOA_REQUEST_CHANNEL_ID}> for review.\n` +
        `> **Starts:** ${loa.formatTimestamp(result.loa.startsAt)}\n` +
        `> **Ends:** ${loa.formatTimestamp(result.loa.endsAt)}`
      )],
      flags: MessageFlags.IsComponentsV2
    });
  }
};
