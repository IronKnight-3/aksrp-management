// Button handlers: Appeals (dashboard appeal-log Approve/Deny buttons).
// Mirrors buttons/erlc.js (BOLO): reviewer-role gate, ephemeral defer,
// atomic decide via utils/appealsReview, then the message flips to its
// resolved card with no buttons. Deny opens a note modal.
const { MessageFlags, ActionRowBuilder, TextInputBuilder, TextInputStyle, ModalBuilder, StringSelectMenuBuilder, StringSelectMenuOptionBuilder } = require('discord.js');
const { client } = require('../../shared');
const { APPEAL_REVIEWER_ROLE_IDS, buildResolvedAppealContainer, canReviewAppeals, decideAppeal } = require('../../../utils/appealsReview');
const Appeal = require('../../../models/Appeal');

async function denyReviewer(interaction) {
  return interaction.reply({
    content: `Only ${APPEAL_REVIEWER_ROLE_IDS.map((id) => `<@&${id}>`).join(' ')} (or the server owner / administrators) may approve or deny appeals.`,
    flags: MessageFlags.Ephemeral,
  }).catch(() => null);
}

module.exports = [
  {
    match: (interaction) => interaction.customId.startsWith('appeal_approve_') || interaction.customId.startsWith('appeal_deny_'),
    async handle(interaction) {
      const isApprove = interaction.customId.startsWith('appeal_approve_');
      const appealId = interaction.customId.replace(isApprove ? 'appeal_approve_' : 'appeal_deny_', '');
      const _peek = await Appeal.findById(appealId).select('type').lean().catch(() => null);
      if (!canReviewAppeals(interaction, _peek?.type)) return denyReviewer(interaction);

      if (!isApprove) {
        const isReport = _peek?.type === 'other';
        const modal = new ModalBuilder()
          .setCustomId(`appeal_deny_submit_${appealId}`)
          .setTitle(isReport ? 'Dismiss user report' : 'Deny appeal');
        modal.addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('review_note')
            .setLabel(isReport ? 'Note for the reporter (optional)' : 'Note for the appellant (optional)')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(false)
            .setMaxLength(1000)
        ));
        return interaction.showModal(modal);
      }

      // User reports are not appeals: actioning one means picking an
      // existing Discord punishment (warn / timeout / kick / ban).
      if (_peek?.type === 'other') {
        const row = new ActionRowBuilder().addComponents(
          new StringSelectMenuBuilder()
            .setCustomId(`report_punish_${appealId}`)
            .setPlaceholder('Choose the Discord punishment to apply…')
            .addOptions([
              new StringSelectMenuOptionBuilder().setLabel('Warn').setValue('warn').setDescription('Formal warning — DMed + logged to mod history').setEmoji('⚠️'),
              new StringSelectMenuOptionBuilder().setLabel('Timeout').setValue('timeout').setDescription('Mute the reported user (duration next step)').setEmoji('⏱️'),
              new StringSelectMenuOptionBuilder().setLabel('Kick').setValue('kick').setDescription('Remove them from the server').setEmoji('👢'),
              new StringSelectMenuOptionBuilder().setLabel('Ban').setValue('ban').setDescription('Ban them from the server (they can appeal)').setEmoji('🔨'),
            ])
        );
        return interaction.reply({
          content: 'This is a **user report**, not an appeal. Pick the Discord punishment to apply to the reported user — they are DMed first and it is written to the real punishment logs, same as \`/warn\`, \`/timeout\`, \`/kick\` and \`/ban\`.',
          components: [row],
          flags: MessageFlags.Ephemeral,
        }).catch(() => null);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const result = await decideAppeal(client, interaction.guild, appealId, interaction.user.id, 'approved', null);
      if (!result.ok) return interaction.editReply({ content: result.error });

      await interaction.message.edit({
        components: [buildResolvedAppealContainer(result.appeal.toObject ? result.appeal.toObject() : result.appeal)],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] },
      }).catch(() => null);
      return interaction.editReply({ content: `Appeal approved.${result.effects?.length ? ` (${result.effects.join(', ')})` : ''}` });
    }
  },
];
