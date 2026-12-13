const { MessageFlags, ModalBuilder, ActionRowBuilder, ContainerBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const ApplicationSubmission = require('../../../models/ApplicationSubmission');
const applications = require('../../../utils/applicationWorkflow');
const tickets = require('../../../utils/tickets');

function allowed(member) { return applications.hasRoleOrHigher(member, applications.REVIEW_ROLE_ID); }

module.exports = [
  {
    match: i => i.isButton() && i.customId.startsWith('application_start_'),
    async handle(interaction) {
      const type = interaction.customId.slice('application_start_'.length);
      if (!applications.TYPES[type] || !interaction.guild) return interaction.reply({ content: 'This application button is invalid.', flags: MessageFlags.Ephemeral });
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await applications.beginApplication(interaction.guild, interaction.user, type);
      return interaction.editReply(result.ok ? 'I sent the application questions to your DMs.' : result.error);
    }
  },
  {
    match: i => i.isButton() && i.customId.startsWith('application_cancel_'),
    async handle(interaction) {
      const id = interaction.customId.slice('application_cancel_'.length);
      await interaction.deferUpdate();
      const doc = await ApplicationSubmission.findOneAndUpdate(
        { _id: id, applicantId: interaction.user.id, status: 'in_progress' },
        { $set: { status: 'cancelled' } },
        { new: true }
      ).catch(() => null);
      const body = new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(doc
          ? '# Application Cancelled\nYour application draft has been cancelled. You can start a new one from the server application panel.'
          : '# Application Inactive\nThis application is already submitted, cancelled, or no longer available.')
      );
      return interaction.message.edit({ components: [body], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    }
  },
  {
    match: i => i.isButton() && i.customId.startsWith('application_answer_'),
    async handle(interaction) {
      const customId = interaction.customId;
      const currentType = Object.keys(applications.TYPES).find(type => customId.startsWith(`application_answer_${type}_`));
      if (currentType) {
        const tail = customId.slice(`application_answer_${currentType}_`.length).split('_');
        const submissionId = tail[0];
        const index = Number(tail[1]);
        if (!/^[a-f\d]{24}$/i.test(submissionId) || !Number.isInteger(index) || index < 0) {
          return interaction.reply({ content: 'This application button is invalid.', flags: MessageFlags.Ephemeral });
        }
        return interaction.showModal(applications.buildAnswerModal(currentType, submissionId, index, interaction.message.id));
      }

      // Older DMs have no application type encoded in the button ID. Acknowledge
      // immediately, then refresh the prompt with a current button ID.
      const legacy = customId.match(/^application_answer_([a-f\d]{24})_(\d+)$/i);
      if (!legacy) return interaction.reply({ content: 'This application button is invalid.', flags: MessageFlags.Ephemeral });
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const [, submissionId, indexText] = legacy;
      const doc = await ApplicationSubmission.findById(submissionId).catch(() => null);
      if (!doc || doc.applicantId !== interaction.user.id || doc.status !== 'in_progress') return interaction.editReply('This application is no longer active.');
      const index = Number(indexText);
      if (doc.questionIndex !== index) return interaction.editReply('I refreshed your current application question in DMs. Use its Answer button.');
      await interaction.user.send({ components: [applications.buildPromptContainer(doc, index)], flags: MessageFlags.IsComponentsV2 });
      return interaction.editReply('I refreshed this application question. Use the Answer button in your newest DM.');
    }
  },
  {
    match: i => i.isButton() && i.customId.startsWith('application_review_pass_'),
    async handle(interaction) {
      if (!allowed(interaction.member)) return interaction.reply({ content: 'Only the High Rank role or higher can review applications.', flags: MessageFlags.Ephemeral });
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const id = interaction.customId.slice('application_review_pass_'.length);
      const doc = await ApplicationSubmission.findOneAndUpdate({ _id: id, guildId: interaction.guild.id, status: 'submitted' }, { $set: { status: 'processing' } }, { new: true });
      if (!doc) return interaction.editReply('This application has already been reviewed or is unavailable.');
      let result;
      try {
        result = await applications.decideApplication(interaction.guild, { applicantId: doc.applicantId, reviewerId: interaction.user.id, type: doc.type, approved: true, reason: 'Passed application.' });
      } catch (error) {
        console.error('[Applications] Pass decision failed:', error);
        doc.status = 'submitted'; await doc.save().catch(() => null);
        return interaction.editReply('The application could not be passed. It remains available for review.');
      }
      if (!result.ok) {
        doc.status = 'submitted'; await doc.save();
        return interaction.editReply(result.error);
      }
      doc.status = 'reviewed'; doc.decision = 'approved'; doc.reviewerId = interaction.user.id; doc.reviewReason = 'Passed application.'; doc.reviewedAt = new Date(); await doc.save();
      const channel = await interaction.guild.channels.fetch(doc.reviewChannelId).catch(() => null);
      const message = channel ? await channel.messages.fetch(doc.reviewMessageId).catch(() => null) : null;
      if (message) await message.edit({ components: [await applications.buildSubmissionContainer(doc, await interaction.client.users.fetch(doc.applicantId), interaction.guild)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
      return interaction.editReply(`Application passed. The existing application result embed and role assignments were applied.`);
    }
  },
  {
    match: i => i.isButton() && i.customId.startsWith('application_review_fail_'),
    async handle(interaction) {
      if (!allowed(interaction.member)) return interaction.reply({ content: 'Only the High Rank role or higher can review applications.', flags: MessageFlags.Ephemeral });
      const id = interaction.customId.slice('application_review_fail_'.length);
      const modal = new ModalBuilder().setCustomId(`application_deny_modal_${id}`).setTitle('Deny Application')
        .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('reason').setLabel('Reason for denial').setStyle(TextInputStyle.Paragraph).setMinLength(3).setMaxLength(500).setRequired(true)));
      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.isButton() && i.customId.startsWith('application_open_ticket_'),
    async handle(interaction) {
      if (!allowed(interaction.member)) return interaction.reply({ content: 'Only the High Rank role or higher can open an application ticket.', flags: MessageFlags.Ephemeral });
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const doc = await ApplicationSubmission.findOne({ _id: interaction.customId.slice('application_open_ticket_'.length), guildId: interaction.guild.id, status: { $in: ['submitted', 'reviewed'] } });
      if (!doc) return interaction.editReply('This application is unavailable.');
      if (doc.ticketChannelId) return interaction.editReply(`An application ticket already exists: <#${doc.ticketChannelId}>.`);
      const applicant = await interaction.guild.members.fetch(doc.applicantId).catch(() => null);
      if (!applicant) return interaction.editReply('The applicant has left the server; I cannot open a shared ticket.');
      const opened = await tickets.openTicket(interaction.guild, applicant, 'highrank', { description: `Application review - ${applications.TYPES[doc.type].label}` }, {
        bypassLimits: true, restrictedOpener: true, ticketPurpose: `Application review - ${applications.TYPES[doc.type].label}`, extraViewerIds: [interaction.user.id]
      });
      if (!opened.ok) return interaction.editReply(opened.error);
      const claimed = await tickets.claimTicket(interaction.guild, opened.ticket._id, interaction.user.id);
      if (!claimed.ok) return interaction.editReply(`Ticket opened in <#${opened.channel.id}>, but could not be auto-claimed: ${claimed.error}`);
      doc.ticketId = String(opened.ticket._id); doc.ticketChannelId = opened.channel.id; await doc.save();
      const channel = await interaction.guild.channels.fetch(doc.reviewChannelId).catch(() => null);
      const message = channel ? await channel.messages.fetch(doc.reviewMessageId).catch(() => null) : null;
      if (message) await message.edit({ components: [await applications.buildSubmissionContainer(doc, await interaction.client.users.fetch(doc.applicantId), interaction.guild)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
      return interaction.editReply(`High Rank ticket opened and claimed by you: <#${opened.channel.id}>.`);
    }
  }
];
