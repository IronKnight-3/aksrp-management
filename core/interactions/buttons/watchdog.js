const { ContainerBuilder, MessageFlags, TextDisplayBuilder } = require('discord.js');
const WatchdogAlert = require('../../../models/WatchdogAlert');
const watchdog = require('../../../utils/watchdog');

function evidenceContainer(text) {
  return new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

module.exports = [
  {
    match: i => i.customId.startsWith('watchdog_evidence:'),
    async handle(interaction) {
      const alertId = interaction.customId.replace('watchdog_evidence:', '');
      await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => null);
      const alert = await WatchdogAlert.findById(alertId).catch(() => null);
      if (!alert) {
        return interaction.editReply({ components: [evidenceContainer('Alert not found (it may have been cleared).')], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
      const pack = await watchdog.buildEvidencePack(interaction.guild, alert).catch(() => null);
      const text = pack
        ? `<:hazard:1516053028258451456> **Watchdog evidence pack**\n\n${pack}`
        : 'Could not build the evidence pack right now — try again in a moment.';
      return interaction.editReply({ components: [evidenceContainer(text)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    },
  },
];
