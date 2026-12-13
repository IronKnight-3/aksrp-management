const { ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const WatchdogAlert = require('../../../models/WatchdogAlert');

function statusContainer(alert, statusLine) {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<:hazard:1516053028258451456> **Watchdog Alert: ${alert?.alertType || 'Alert'}**\n` +
      `**Target:** ${alert?.targetUsername || 'Unknown'}${alert?.targetRobloxId ? ` (\`${alert.targetRobloxId}\`)` : ''}\n` +
      `**AI Reasoning:** ${alert?.aiReason || '-'}`
    ));
  const kills = (alert?.recentKills || []).slice(0, 8);
  if (kills.length) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('**Recent Kills:**\n```\n' + kills.join('\n') + '\n```'));
  }
  container
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(statusLine));
  return container;
}

module.exports = [
  {
    match: i => i.customId.startsWith('watchdog_action_'),
    async handle(interaction) {
      const action = interaction.values[0];
      const alertId = interaction.customId.replace('watchdog_action_', '');

      if (action === 'dismiss') {
        const alert = await WatchdogAlert.findById(alertId).catch(() => null);
        await WatchdogAlert.findByIdAndUpdate(alertId, { status: 'dismissed' }).catch(() => null);
        // Rebuild the V2 container with a dismissed status instead of
        // clearing components - an empty V2 update is rejected by Discord
        // with 50006 "Cannot send an empty message".
        try {
          await interaction.update({
            components: [statusContainer(alert, `<a:xmark:1482372774684000306> Dismissed by ${interaction.user}`)],
            flags: MessageFlags.IsComponentsV2,
          });
        } catch {
          await interaction.deferUpdate().catch(() => null);
        }
        return;
      }

      const alert = await WatchdogAlert.findById(alertId);
      if (!alert) return interaction.reply({ content: 'Alert not found.', flags: 64 });

      const modal = new ModalBuilder()
        .setCustomId(`watchdog_execute_${alertId}_${action}`)
        .setTitle(`Action: ${action.toUpperCase()} - ${alert.targetUsername}`)
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reason')
            .setLabel('Reason')
            .setStyle(TextInputStyle.Paragraph)
            .setValue(alert.aiReason)
            .setRequired(true)
        ));

      return interaction.showModal(modal);
    }
  }
];
