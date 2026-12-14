const { 
  MessageFlags, ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, 
  ModalBuilder, TextInputBuilder, TextInputStyle 
} = require('discord.js');
const PlayerReport = require('../../../models/PlayerReport');
const tickets = require('../../../utils/tickets');

function ephemeralEmbed(text, isError = false) {
  return {
    components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${isError ? '<a:xmark:1482372774684000306> ' : '<a:checkmark:1482036290022015014> '}${text}`))],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

module.exports = [
  {
    match: i => i.customId === 'report_submit',
    async handle(interaction) {
      const modal = new ModalBuilder()
        .setCustomId('report_submit_modal')
        .setTitle('Submit Player Report')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('reported_username').setLabel('Reported User Roblox Username').setStyle(TextInputStyle.Short).setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('rule_broken').setLabel('What rule did they break?').setStyle(TextInputStyle.Short).setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('description').setLabel('Briefly describe the incident').setStyle(TextInputStyle.Paragraph).setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('evidence').setLabel('Evidence Link (Medal, Streamable, Imgur)').setStyle(TextInputStyle.Short).setRequired(true)
          )
        );
      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('report_approve_'),
    async handle(interaction) {
      const reportId = interaction.customId.replace('report_approve_', '');
      const modal = new ModalBuilder()
        .setCustomId(`report_approve_modal_${reportId}`)
        .setTitle('Approve Report')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('punishment_type').setLabel('Punishment (Warning, Kick, Ban, BOLO)').setStyle(TextInputStyle.Short).setRequired(true)
          ),
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('reason').setLabel('Reason for Punishment').setStyle(TextInputStyle.Paragraph).setRequired(true)
          )
        );
      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('report_deny_'),
    async handle(interaction) {
      const reportId = interaction.customId.replace('report_deny_', '');
      const modal = new ModalBuilder()
        .setCustomId(`report_deny_modal_${reportId}`)
        .setTitle('Deny Report')
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder().setCustomId('reason').setLabel('Reason for Denial').setStyle(TextInputStyle.Paragraph).setRequired(true)
          )
        );
      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('report_ticket_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reportId = interaction.customId.replace('report_ticket_', '');
      
      const report = await PlayerReport.findById(reportId).lean().catch(() => null);
      if (!report) return interaction.editReply(ephemeralEmbed('Report not found.', true));

      const submitter = await interaction.guild.members.fetch(report.submitterId).catch(() => null);
      if (!submitter) return interaction.editReply(ephemeralEmbed('The submitter is no longer in the server.', true));

      // Open an Ingame Reports ticket with the submitter and the staff
      // member. This is its own ticket type (utils/tickets.js:
      // TICKET_TYPES.ingamereports) but goes through the standard
      // openTicket() logic exactly like every other category.
      const details = [
        '**Ingame Report** - opened from the in-game report form.',
        report.reportedUsername || report.reported_username || report.reportedRobloxName ? `Reported player: ${report.reportedUsername || report.reported_username || report.reportedRobloxName}` : null,
        report.ruleBroken || report.rule_broken ? `Rule broken: ${report.ruleBroken || report.rule_broken}` : null,
        report.description || report.reason ? `Incident: ${report.description || report.reason}` : null,
        report.evidenceUrls?.length ? `Evidence: ${report.evidenceUrls.join(', ')}` : report.evidence ? `Evidence: ${report.evidence}` : null,
        `Submitted by: <@${report.submitterId}>`
      ].filter(Boolean).join('\n');

      const result = await tickets.openTicket(interaction.guild, submitter, 'ingamereports', {
        description: details
      }, {
        bypassLimits: true,
        extraViewerIds: [interaction.user.id], // Adds the staff member who clicked
        restrictedOpener: false
      });

      if (result.ok) {
        return interaction.editReply(ephemeralEmbed(`Ticket opened successfully: <#${result.channel.id}>`));
      } else {
        return interaction.editReply(ephemeralEmbed(`Failed to open ticket: ${result.error}`, true));
      }
    }
  }
];