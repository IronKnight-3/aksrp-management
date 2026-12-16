// Modal handlers: automod review.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { AutomodCase, MessageFlags, applyAutomodAction, getGuildConfig, logAutomodApproval, requireConfiguredRole } = require('../../shared');


module.exports = [
  // Automod: Change Punishment modal submit -> applies the newly chosen action
  {
    match: (interaction) => interaction.customId.startsWith('automod_change_modal_'),
    async handle(interaction) {
      try {
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const rest = interaction.customId.replace('automod_change_modal_', '');
        const lastUnderscore = rest.lastIndexOf('_');
        const caseId = rest.slice(0, lastUnderscore);
        const chosenAction = rest.slice(lastUnderscore + 1);
        const reason = interaction.fields.getTextInputValue('automod_reason_input');

        const caseData = await AutomodCase.findOne({ caseId });
        if (!caseData) return interaction.editReply({ content: 'Case data not found in the database.' });

        const result = await applyAutomodAction(interaction.guild, caseData.userId, chosenAction, reason, caseData.severity, interaction.user.id, caseId);

        caseData.status = 'approved';
        caseData.finalAction = chosenAction;
        caseData.reasoning = reason;
        caseData.actionedBy = interaction.user.id;
        await caseData.save().catch(() => null);

        const { buildAlertContainer, releaseQuarantine } = require('../../../utils/automod');

        if (caseData.quarantined) {
          const quarantinedMember = await interaction.guild.members.fetch(caseData.userId).catch(() => null);
          if (quarantinedMember) {
            await releaseQuarantine(quarantinedMember, `Automod case ${caseId} resolved (approved)`, caseData.preQuarantineRoles);
          }
        }

        const { moderationRoles: __notifyRoleIds } = (await getGuildConfig(interaction.guild.id)).roles || {};
        const updatedContainer = buildAlertContainer({
          notifyRoleIds: __notifyRoleIds || [],
          caseId,
          authorMention: `<@${caseData.userId}>`,
          authorId: caseData.userId,
          channelMention: `<#${caseData.channelId}>`,
          content: caseData.messageContent,
          category: caseData.category,
          severity: caseData.severity,
          reasoning: reason,
          proposedAction: caseData.proposedAction,
          status: 'approved',
          actionedByMention: interaction.user.toString(),
          finalAction: chosenAction,
          quarantined: caseData.quarantined
        });
        // This modal was opened from an ephemeral select-menu message, not the

        // original alert panel directly - fetch and edit the actual panel
        const AUTOMOD_LOG_CHANNEL_ID = (await getGuildConfig(interaction.guild.id).catch(() => null))?.channels?.automodLog || null;
        // message (in the automod log channel) using its stored ID.
        const logChannel = AUTOMOD_LOG_CHANNEL_ID ? await interaction.guild.channels.fetch(AUTOMOD_LOG_CHANNEL_ID).catch(() => null) : null;
        const alertMessage = caseData.messageId ? await logChannel?.messages.fetch(caseData.messageId).catch(() => null) : null;
        if (alertMessage) {
          await alertMessage.edit({ components: [updatedContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        }

        // Log to the mod-log channel regardless of outcome - same reasoning
        // as the plain-approve handler above: a failed action shouldn't
        // vanish silently.
        await logAutomodApproval(interaction.guild, {
          caseId,
          userId: caseData.userId,
          action: chosenAction,
          approverMention: interaction.user.toString(),
          reason,
          success: result.success,
          error: result.error
        });

        return interaction.editReply({
          content: result.success
            ? `Applied \`${chosenAction.toUpperCase()}\` to <@${caseData.userId}>.`
            : `Case marked approved, but the action failed: \`${result.error}\``
        });
      } catch (err) {
        console.error('automod_change_modal fault:', err);
        return interaction.editReply({ content: `Something went wrong: \`${err.message}\`` }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];
