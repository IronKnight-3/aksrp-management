const { MessageFlags } = require('discord.js');
const StaffTraining = require('../../../models/StaffTraining');
const training = require('../../../utils/training');

module.exports = [
  {
    match: interaction => interaction.isButton() && interaction.customId.startsWith(training.ATTEND_BUTTON_PREFIX),
    async handle(interaction) {
      try {
      const trainingId = interaction.customId.slice(training.ATTEND_BUTTON_PREFIX.length);
      const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member?.roles.cache.has(training.TRAINEE_ROLE_ID)) {
        return interaction.reply({ content: `Only members with <@&${training.TRAINEE_ROLE_ID}> may reserve a trainee spot.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const now = new Date();
      // No future-start requirement (matches the web enroll endpoint):
      // a trainee can still claim a spot after the start time while the
      // training is announced - the trainer closes sign-ups by
      // completing/cancelling it.
      const updated = await StaffTraining.findOneAndUpdate({
        guildId: interaction.guild.id,
        trainingId,
        status: 'announced',
        'attendees.traineeId': { $ne: interaction.user.id },
        $expr: { $lt: [{ $size: '$attendees' }, '$capacity'] }
      }, {
        $push: { attendees: { traineeId: interaction.user.id, signedUpAt: now } }
      }, { new: true });

      if (!updated) {
        const current = await StaffTraining.findOne({ guildId: interaction.guild.id, trainingId });
        if (!current) return interaction.editReply({ content: 'This training is no longer available.' });
        if (current.attendees.some(entry => entry.traineeId === interaction.user.id)) {
          return interaction.editReply({ content: 'You already reserved a spot in this training.' });
        }
        if (current.status !== 'announced') {
          return interaction.editReply({ content: 'This training is no longer accepting attendees.' });
        }
        if (current.attendees.length >= current.capacity) {
          return interaction.editReply({ content: 'This training has reached its attendee limit.' });
        }
        return interaction.editReply({ content: 'Your spot could not be reserved. Please try again.' });
      }

      await training.refreshAnnouncement(interaction.guild, updated).catch(error => {
        console.error(`[Training] Could not update attendee count for ${trainingId}:`, error.message);
      });
      return interaction.editReply({ content: `Your spot is reserved. Training starts <t:${Math.floor(updated.startAt.getTime() / 1000)}:R>. Join the game within five minutes before it begins.` });
      } catch (error) {
        console.error('[Training] Attendance button failed:', error);
        const payload = { content: 'Your training spot could not be reserved. Please try again.' };
        if (interaction.deferred || interaction.replied) return interaction.editReply(payload).catch(() => null);
        return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
    }
  },
  {
    // Continue button under the end-of-training checklist select:
    // opens the score modal (pending checklist is consumed on submit).
    match: interaction => interaction.isButton() && interaction.customId.startsWith('stafftraining_checklist_continue_'),
    async handle(interaction) {
      const match = String(interaction.customId).match(/^stafftraining_checklist_continue_([A-Z0-9]+)_(\d{17,20})_(pass|fail)$/i);
      if (!match) return interaction.reply({ content: 'This checklist is invalid.', flags: MessageFlags.Ephemeral });
      const [, trainingId, traineeId, result] = match;
      const { trainingResultModal } = require('../../../commands/training');
      return interaction.showModal(trainingResultModal(trainingId, traineeId, interaction.user.id, result.toLowerCase()));
    }
  }
];
