// Modal handler: appeal denial note (submitted from the Deny button on
// the appeal-log message). Decides the appeal, flips the log message to
// its resolved card, and DMs the appellant via utils/appealsReview.
const { MessageFlags } = require('discord.js');
const { client } = require('../../shared');
const { APPEAL_REVIEWER_ROLE_IDS, buildResolvedAppealContainer, canReviewAppeals, decideAppeal } = require('../../../utils/appealsReview');
const Appeal = require('../../../models/Appeal');
const { parseDuration } = require('../../../utils/infractions');

module.exports = [
  {
    match: (i) => i.customId.startsWith('appeal_deny_submit_'),
    async handle(interaction) {
      const _peek = await Appeal.findById(interaction.customId.replace('appeal_deny_submit_', '')).select('type').lean().catch(() => null);
      if (!canReviewAppeals(interaction, _peek?.type)) {
        return interaction.reply({
          content: `Only ${APPEAL_REVIEWER_ROLE_IDS.map((id) => `<@&${id}>`).join(' ')} (or the server owner / administrators) may approve or deny appeals.`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => null);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const appealId = interaction.customId.replace('appeal_deny_submit_', '');
      const note = interaction.fields.getTextInputValue('review_note') || null;
      const result = await decideAppeal(client, interaction.guild, appealId, interaction.user.id, 'denied', note);
      if (!result.ok) return interaction.editReply({ content: result.error });

      const appeal = result.appeal.toObject ? result.appeal.toObject() : result.appeal;
      if (appeal.logChannelId && appeal.logMessageId) {
        const channel = await interaction.guild.channels.fetch(appeal.logChannelId).catch(() => null);
        const message = await channel?.messages.fetch(appeal.logMessageId).catch(() => null);
        if (message) {
          await message.edit({
            components: [buildResolvedAppealContainer(appeal)],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
          }).catch(() => null);
        }
      }
      return interaction.editReply({ content: _peek?.type === 'other' ? 'Report dismissed - the reporter has been DMed.' : 'Appeal denied - the appellant has been DMed.' });
    }
  },
  {
    // User-report punishment submit (from the report_punish_ picker):
    // applies the chosen Discord punishment via appealsReview, flips the
    // log message to its resolved Report card, DMs the reporter.
    match: (i) => i.customId.startsWith('report_punish_submit_'),
    async handle(interaction) {
      const rest = interaction.customId.replace('report_punish_submit_', '');
      const pun = rest.split('_').pop();
      const appealId = rest.slice(0, rest.length - pun.length - 1);
      const _peek = await Appeal.findById(appealId).select('type').lean().catch(() => null);
      if (!canReviewAppeals(interaction, _peek?.type)) {
        return interaction.reply({
          content: `Only ${APPEAL_REVIEWER_ROLE_IDS.map((id) => `<@&${id}>`).join(' ')} (or the server owner / administrators) may action reports.`,
          flags: MessageFlags.Ephemeral,
        }).catch(() => null);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const reason = interaction.fields.getTextInputValue('punishment_reason') || null;
      let durationMs = 86400000;
      if (pun === 'timeout') {
        const raw = interaction.fields.getTextInputValue('punishment_duration') || '';
        if (String(raw).trim()) {
          const parsed = parseDuration(String(raw).trim());
          if (!parsed?.ok) return interaction.editReply({ content: `Invalid timeout duration: ${parsed?.error || 'use e.g. 2h, 1d, 7d.'} Nothing was applied - press Action Report again.` });
          const ms = parsed.ms ?? parsed.durationMs ?? parsed.value;
          if (ms && Number.isFinite(ms)) durationMs = ms;
        }
      }
      const result = await decideAppeal(client, interaction.guild, appealId, interaction.user.id, 'approved', null, { type: pun, reason, durationMs });
      if (!result.ok) return interaction.editReply({ content: result.error });

      const appeal = result.appeal.toObject ? result.appeal.toObject() : result.appeal;
      if (appeal.logChannelId && appeal.logMessageId) {
        const channel = await interaction.guild.channels.fetch(appeal.logChannelId).catch(() => null);
        const message = await channel?.messages.fetch(appeal.logMessageId).catch(() => null);
        if (message) {
          await message.edit({
            components: [buildResolvedAppealContainer(appeal)],
            flags: MessageFlags.IsComponentsV2,
            allowedMentions: { parse: [] },
          }).catch(() => null);
        }
      }
      return interaction.editReply({ content: `Report actioned - ${result.effects?.join(', ') || 'punishment applied'}. The reporter has been DMed.` });
    }
  },
];
