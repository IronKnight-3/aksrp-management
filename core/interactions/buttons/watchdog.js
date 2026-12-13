const { ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('discord.js');
const WatchdogAlert = require('../../../models/WatchdogAlert');
const watchdog = require('../../../utils/watchdog');
const { openTicket } = require('../../../utils/tickets');

function evidenceContainer(text) {
  return new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

module.exports = [
  {
    match: i => i.customId.startsWith('watchdog_evidence:'),
    async handle(interaction) {
      const alertId = interaction.customId.replace('watchdog_evidence:', '');
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => null);
      const alert = await WatchdogAlert.findById(alertId).catch(() => null);
      if (!alert) {
        return interaction.editReply({ components: [evidenceContainer('Alert not found (it may have been cleared).')], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
      const pack = await watchdog.buildEvidencePack(interaction.guild, alert).catch(() => null);
      const text = pack
        ? `<:hazard:1516053028258451456> **Watchdog evidence pack**\n\n${pack}`
        : 'Could not build the evidence pack right now — try again in a moment.';
      return interaction.editReply({ components: [evidenceContainer(text)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    },
  },
  {
    // Fast-path: open a management case ticket for this alert with the
    // evidence pack posted inside, and link the alert to the ticket.
    match: i => i.customId.startsWith('watchdog_case:'),
    async handle(interaction) {
      const alertId = interaction.customId.replace('watchdog_case:', '');
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => null);
      const alert = await WatchdogAlert.findById(alertId).catch(() => null);
      if (!alert) {
        return interaction.editReply({ components: [evidenceContainer('Alert not found (it may have been cleared).')], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
      if (alert.linkedChannelId) {
        return interaction.editReply({ components: [evidenceContainer(`This alert already has a case ticket: <#${alert.linkedChannelId}> (#${alert.linkedTicketNumber || '?'})`)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
      const guild = interaction.guild;
      const member = await guild.members.fetch(interaction.user.id).catch(() => interaction.member);
      const description = `Watchdog case opened by ${interaction.user.username} for ${alert.targetUsername} (${alert.targetRobloxId}) — ${alert.alertType}. ${String(alert.aiReason || '').slice(0, 800)}`.slice(0, 1400);
      const result = await openTicket(guild, member, 'management', { description }, { bypassLimits: true }).catch((e) => ({ ok: false, error: e.message }));
      if (!result?.ok) {
        return interaction.editReply({ components: [evidenceContainer(`Could not open the case ticket: ${result?.error || 'unknown error'}`)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
      const { ticket, channel } = result;
      try {
        const pack = await watchdog.buildEvidencePack(guild, alert).catch(() => null);
        if (pack) {
          await channel.send({
            components: [evidenceContainer(`<:hazard:1516053028258451456> **Watchdog evidence pack for case #${ticket.ticketNumber}**\n\n${pack}`.slice(0, 3800))],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
          }).catch(() => null);
        }
      } catch { /* ticket still opened; pack is best-effort here */ }
      alert.linkedTicketNumber = ticket.ticketNumber;
      alert.linkedChannelId = channel.id;
      await alert.save().catch(() => null);
      return interaction.editReply({ components: [evidenceContainer(`Case ticket <#${channel.id}> (#${ticket.ticketNumber}) opened for **${alert.targetUsername}** with the evidence pack attached.`)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    },
  },
];
