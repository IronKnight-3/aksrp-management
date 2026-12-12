// Button handlers: automod review.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, AutomodCase, MessageFlags, StringSelectMenuBuilder, applyAutomodAction, getGuildConfig, logAutomodApproval, requireConfiguredRole } = require('../../shared');


module.exports = [
  // Automod: Approve Punishment (applies the AI/regex-proposed action as-is)
  {
    match: (interaction) => interaction.customId.startsWith('automod_approve_'),
    async handle(interaction) {
      try {
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const caseId = interaction.customId.replace('automod_approve_', '');
        const caseData = await AutomodCase.findOne({ caseId });
        if (!caseData) return interaction.editReply({ content: 'Case data not found in the database.' });

        const result = await applyAutomodAction(interaction.guild, caseData.userId, caseData.proposedAction, caseData.reasoning, caseData.severity, interaction.user.id, caseId);

        caseData.status = 'approved';
        caseData.finalAction = caseData.proposedAction;
        caseData.actionedBy = interaction.user.id;
        await caseData.save().catch(() => null);

        const { buildAlertContainer, releaseQuarantine } = require('../../../utils/automod');

        // Case has been formally actioned now (ban/kick removes them from
        // the guild anyway; warn/timeout means they're staying, so the
        // quarantine role's job — isolating them pending review — is done
        // and shouldn't persist past that review.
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
          reasoning: caseData.reasoning,
          proposedAction: caseData.proposedAction,
          status: 'approved',
          actionedByMention: interaction.user.toString(),
          finalAction: caseData.finalAction,
          quarantined: caseData.quarantined
        });

        await interaction.message.edit({ components: [updatedContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);

        // Log to the mod-log channel regardless of outcome — a failed
        // automod action (permissions, member already gone, etc.) should
        // still show up so staff notice and can follow up manually,
        // instead of silently vanishing.
        await logAutomodApproval(interaction.guild, {
          caseId,
          userId: caseData.userId,
          action: caseData.proposedAction,
          approverMention: interaction.user.toString(),
          reason: caseData.reasoning,
          success: result.success,
          error: result.error
        });

        return interaction.editReply({
          content: result.success
            ? `Applied \`${caseData.proposedAction.toUpperCase()}\` to <@${caseData.userId}>.`
            : `Case marked approved, but the action failed: \`${result.error}\``
        });
      } catch (err) {
        console.error('automod_approve fault:', err);
        return interaction.editReply({ content: `Something went wrong: \`${err.message}\`` }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Automod: Change Punishment (shows an ephemeral select menu of alternate actions)
  {
    match: (interaction) => interaction.customId.startsWith('automod_change_'),
    async handle(interaction) {
      try {
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        const caseId = interaction.customId.replace('automod_change_', '');

        const { StringSelectMenuBuilder } = require('discord.js');
        const selectMenu = new StringSelectMenuBuilder()
          .setCustomId(`automod_change_select_${caseId}`)
          .setPlaceholder('Select the punishment to apply...')
          .addOptions(
            { label: 'Warn', value: 'warn', description: 'Log a warning case, no other action' },
            { label: 'Timeout', value: 'timeout', description: 'Temporarily mute based on severity' },
            { label: 'Kick', value: 'kick', description: 'Remove from the server (can rejoin)' },
            { label: 'Ban', value: 'ban', description: 'Permanently remove from the server' }
          );

        const row = new ActionRowBuilder().addComponents(selectMenu);
        return await interaction.reply({
          content: 'Select the punishment you want to apply instead:',
          components: [row],
          flags: MessageFlags.Ephemeral
        });
      } catch (err) {
        console.error('automod_change fault:', err);
        return interaction.reply({ content: `Something went wrong: \`${err.message}\``, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Automod: Dismiss (false positive, no action taken)
  {
    match: (interaction) => interaction.customId.startsWith('automod_dismiss_'),
    async handle(interaction) {
      try {
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const caseId = interaction.customId.replace('automod_dismiss_', '');
        const caseData = await AutomodCase.findOne({ caseId });
        if (!caseData) return interaction.editReply({ content: 'Case data not found in the database.' });

        caseData.status = 'dismissed';
        caseData.actionedBy = interaction.user.id;
        await caseData.save().catch(() => null);

        // False positive — release the holding timeout that was applied
        // automatically when the message was flagged, and the quarantine
        // role too, if one was applied.
        const dismissedMember = await interaction.guild.members.fetch(caseData.userId).catch(() => null);
        if (dismissedMember) {
          await dismissedMember.timeout(null, `Automod case ${caseId} dismissed as a false positive`).catch(() => null);
          if (caseData.quarantined) {
            const { releaseQuarantine } = require('../../../utils/automod');
            await releaseQuarantine(dismissedMember, `Automod case ${caseId} dismissed as a false positive`, caseData.preQuarantineRoles);
          }
        }

        const { buildAlertContainer } = require('../../../utils/automod');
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
          reasoning: caseData.reasoning,
          proposedAction: caseData.proposedAction,
          status: 'dismissed',
          actionedByMention: interaction.user.toString(),
          quarantined: false // released above, don't show it as still active
        });

        await interaction.message.edit({ components: [updatedContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        return interaction.editReply({ content: 'Case dismissed.' });
      } catch (err) {
        console.error('automod_dismiss fault:', err);
        return interaction.editReply({ content: `Something went wrong: \`${err.message}\`` }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];