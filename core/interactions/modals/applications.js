const { MessageFlags } = require('discord.js');
const ApplicationSubmission = require('../../../models/ApplicationSubmission');
const applications = require('../../../utils/applicationWorkflow');

module.exports = [
  {
    match: i => i.customId.startsWith('application_answer_modal_'),
    async handle(interaction) {
      await interaction.deferReply(interaction.guild ? { flags: MessageFlags.Ephemeral } : {});
      const customId = interaction.customId;
      const type = Object.keys(applications.TYPES).find(value => customId.startsWith(`application_answer_modal_${value}_`));
      let id;
      let indexText;
      let promptMessageId;
      if (type) {
        const tail = customId.slice(`application_answer_modal_${type}_`.length).split('_');
        [id, indexText, promptMessageId] = tail;
      } else {
        const legacy = customId.match(/^application_answer_modal_([a-f\d]{24})_(\d+)$/i);
        if (legacy) [, id, indexText] = legacy;
      }
      const doc = id ? await ApplicationSubmission.findById(id).catch(() => null) : null;
      if (!doc || doc.applicantId !== interaction.user.id) {
        return interaction.editReply('This application is unavailable.');
      }
      if (type && doc.type !== type) return interaction.editReply('This application question is invalid.');
      return applications.answerQuestion(interaction, doc, Number(indexText), promptMessageId);
    }
  },
  {
    match: i => i.customId.startsWith('application_deny_modal_'),
    async handle(interaction) {
      if (!applications.hasRoleOrHigher(interaction.member, applications.REVIEW_ROLE_ID)) return interaction.reply({ content: 'Only the High Rank role or higher can review applications.', flags: MessageFlags.Ephemeral });
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const id = interaction.customId.slice('application_deny_modal_'.length);
      const doc = await ApplicationSubmission.findOneAndUpdate({ _id: id, guildId: interaction.guild.id, status: 'submitted' }, { $set: { status: 'processing' } }, { new: true });
      if (!doc) return interaction.editReply('This application has already been reviewed or is unavailable.');
      const reason = interaction.fields.getTextInputValue('reason').trim();
      let result;
      try {
        result = await applications.decideApplication(interaction.guild, { applicantId: doc.applicantId, reviewerId: interaction.user.id, type: doc.type, approved: false, reason });
      } catch (error) {
        console.error('[Applications] Deny decision failed:', error);
        doc.status = 'submitted'; await doc.save().catch(() => null);
        return interaction.editReply('The application could not be denied. It remains available for review.');
      }
      if (!result.ok) { doc.status = 'submitted'; await doc.save(); return interaction.editReply(result.error); }
      doc.status = 'reviewed'; doc.decision = 'denied'; doc.reviewerId = interaction.user.id; doc.reviewReason = reason; doc.reviewedAt = new Date(); await doc.save();
      const channel = await interaction.guild.channels.fetch(doc.reviewChannelId).catch(() => null);
      const message = channel ? await channel.messages.fetch(doc.reviewMessageId).catch(() => null) : null;
      if (message) await message.edit({ components: [await applications.buildSubmissionContainer(doc, await interaction.client.users.fetch(doc.applicantId), interaction.guild)], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
      return interaction.editReply('Application denied. The required reason was sent to the applicant.');
    }
  }
];
