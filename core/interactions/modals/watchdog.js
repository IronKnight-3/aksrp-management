const { MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const WatchdogAlert = require('../../../models/WatchdogAlert');
const erlcPunishments = require('../../../utils/erlcPunishments');

// Best-effort: replace the original alert message's action select with a
// closed status container so the same alert can't be actioned twice.
async function closeOriginalAlert(interaction, alert, statusLine) {
  try {
    if (!alert?.messageId || !alert?.channelId || !interaction.guild) return;
    const channel = interaction.guild.channels.cache.get(alert.channelId)
      || await interaction.guild.channels.fetch(alert.channelId).catch(() => null);
    if (!channel?.messages) return;
    const msg = await channel.messages.fetch(alert.messageId).catch(() => null);
    if (!msg) return;
    const container = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `<:hazard:1516053028258451456> **Watchdog Alert: ${alert.alertType || 'Alert'}**\n` +
        `**Target:** ${alert.targetUsername}\n` +
        `**AI Reasoning:** ${alert.aiReason || '—'}`))
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(statusLine));
    await msg.edit({ components: [container], flags: MessageFlags.IsComponentsV2 });
  } catch { /* best-effort */ }
}

module.exports = [
  {
    match: i => i.customId.startsWith('watchdog_execute_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const parts = interaction.customId.split('_');
      const alertId = parts[2];
      const action = parts[3];
      const reason = interaction.fields.getTextInputValue('reason');

      const alert = await WatchdogAlert.findById(alertId);
      if (!alert) return interaction.editReply({ content: 'Alert not found in database.' });

      if (action === 'teleport') {
        // FIXED: Use erlc directly or exported sendInGamePm
        // Actually, erlcPunishments is imported, we just need to export sendInGamePm from utils/erlcPunishments.js
        await erlcPunishments.sendInGamePm(interaction.guild, interaction.user.username, `Teleporting to ${alert.targetUsername}`);
        await WatchdogAlert.findByIdAndUpdate(alertId, { status: 'actioned' });
        await closeOriginalAlert(interaction, alert,
          `<a:checkmark:1482036290022015014> Teleport requested by ${interaction.user} — ${reason}`);
        return interaction.editReply({ content: `Teleport requested for ${alert.targetUsername}. Please use in-game commands to teleport.` });
      }

      // FIXED: Map 'warn' to 'warning' for the ER:LC system
      const mappedType = action === 'warn' ? 'warning' : action;

      // Execute through your existing punishment system
      const result = await erlcPunishments.createPunishment(interaction.client, interaction.guild, {
        type: mappedType,
        targetRaw: alert.targetUsername,
        reason: reason,
        loggedByUsername: interaction.user.username,
        loggedById: interaction.user.id,
        executeInGameAction: true
      });

      if (!result) {
        return interaction.editReply({ content: 'Failed to execute punishment. Check console.' });
      }

      await WatchdogAlert.findByIdAndUpdate(alertId, { status: 'actioned' });
      await closeOriginalAlert(interaction, alert,
        `<a:checkmark:1482036290022015014> **${action.toUpperCase()}** executed by ${interaction.user} — ${reason}`);

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `<a:checkmark:1482036290022015014> **Action Executed**\n` +
          `> **Action:** ${action.toUpperCase()}\n` +
          `> **Target:** ${alert.targetUsername}\n` +
          `> **Reason:** ${reason}`
        ));

      await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }
  }
];
