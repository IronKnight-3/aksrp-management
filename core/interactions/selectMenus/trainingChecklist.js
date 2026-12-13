// End-of-training checklist select (shown by /training result before
// the score modal): trainer picks items the trainee did NOT meet.
// Stored in utils/training.js pending state keyed by
// trainer|training|trainee|result; consumed on modal submit.
const { MessageFlags } = require('discord.js');
const training = require('../../../utils/training');

function parseChecklistSelectId(customId) {
  return String(customId || '').match(/^stafftraining_checklist_select_([A-Z0-9]+)_(\d{17,20})_(pass|fail)$/i);
}

module.exports = [
  {
    match: interaction => interaction.customId?.startsWith('stafftraining_checklist_select_'),
    async handle(interaction) {
      const match = parseChecklistSelectId(interaction.customId);
      if (!match) return interaction.reply({ content: 'This checklist is invalid.', flags: MessageFlags.Ephemeral });
      const [, trainingId, traineeId, result] = match;
      const notMet = (interaction.values || []).filter((v) => training.TRAINING_CHECKLIST_ITEMS.some((i) => i.key === v));
      training.setPendingChecklistNotMet(
        training.pendingChecklistKey({ trainerId: interaction.user.id, trainingId, traineeId, result: result.toLowerCase() }),
        notMet
      );
      const missedLabels = training.TRAINING_CHECKLIST_ITEMS.filter((i) => notMet.includes(i.key)).map((i) => i.label);
      return interaction.update({
        content: missedLabels.length
          ? `Checklist noted — not met: ${missedLabels.join('; ')}. Press **Continue to scores** below.`
          : 'Checklist noted — all items met. Press **Continue to scores** below.',
        components: interaction.message.components,
        flags: MessageFlags.Ephemeral,
      }).catch(() => null);
    }
  }
];
