// Select handler: Discord punishment picker for user reports (appeal
// type 'other'). Choosing a punishment opens the reason/duration modal
// whose submit handler lives in modals/appeals.js.
const { MessageFlags, ActionRowBuilder, TextInputBuilder, TextInputStyle, ModalBuilder } = require('discord.js');
const { APPEAL_REVIEWER_ROLE_IDS, canReviewAppeals } = require('../../../utils/appealsReview');
const Appeal = require('../../../models/Appeal');

const LABELS = { warn: 'Warn', timeout: 'Timeout', kick: 'Kick', ban: 'Ban' };

module.exports = [
  {
    match: (i) => i.customId.startsWith('report_punish_') && !i.customId.startsWith('report_punish_submit_'),
    async handle(interaction) {
      const appealId = interaction.customId.replace('report_punish_', '');
      const pun = interaction.values?.[0];
      const deny = (content) => interaction.reply({
        content,
        flags: MessageFlags.Ephemeral,
      }).catch(() => null);

      if (!LABELS[pun]) return deny('Pick a punishment first.');
      const peek = await Appeal.findById(appealId).select('type status whyBanned').lean().catch(() => null);
      if (!canReviewAppeals(interaction, peek?.type)) {
        return deny(`Only ${APPEAL_REVIEWER_ROLE_IDS.map((id) => `<@&${id}>`).join(' ')} (or the server owner / administrators) may action reports.`);
      }
      if (!peek || peek.type !== 'other') return deny('This is not a user report.');
      if (peek.status !== 'pending') return deny(`This report was already ${peek.status}.`);

      const modal = new ModalBuilder()
        .setCustomId(`report_punish_submit_${appealId}_${pun}`)
        .setTitle(`Action report — ${LABELS[pun]}`);
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('punishment_reason')
            .setLabel('Reason (shown to the user & logged)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(1000)
            .setValue(String(peek.whyBanned || '').slice(0, 900) || undefined)
        )
      );
      if (pun === 'timeout') {
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('punishment_duration')
              .setLabel('Duration — e.g. 30m, 2h, 1d, 7d (default 1d)')
              .setStyle(TextInputStyle.Short)
              .setRequired(false)
              .setMaxLength(16)
            )
        );
      }
      return interaction.showModal(modal);
    },
  },
];
