const { MessageFlags } = require('discord.js');
const StaffTraining = require('../../../models/StaffTraining');
const training = require('../../../utils/training');

function parseScore(value, label) {
  const normalized = String(value || '').trim();
  if (!/^\d{1,2}$/.test(normalized)) return { ok: false, error: `${label} must be a whole number from 1 to 10.` };
  const number = Number(normalized);
  if (number < 1 || number > 10) return { ok: false, error: `${label} must be from 1 to 10.` };
  return { ok: true, value: number };
}

function resultModalId(interaction) {
  return String(interaction.customId || '').match(/^stafftraining_result_([A-Z0-9]+)_(\d{17,20})_(\d{17,20})_(pass|fail)$/i);
}

module.exports = [
  {
    match: interaction => interaction.customId?.startsWith('stafftraining_result_'),
    async handle(interaction) {
      try {
        const match = resultModalId(interaction);
        if (!match) return interaction.reply({ content: 'This training result form is invalid.', flags: MessageFlags.Ephemeral });
        const [, trainingId, traineeId, trainerId, resultRaw] = match;
        if (trainerId !== interaction.user.id) {
          return interaction.reply({ content: 'This training result form belongs to another trainer.', flags: MessageFlags.Ephemeral });
        }
        // Nobody records their own result, even with the trainer role.
        if (traineeId === interaction.user.id) {
          return interaction.reply({ content: 'You cannot record your own training result. The trainer hosting this training records it.', flags: MessageFlags.Ephemeral });
        }
        if (!interaction.member.roles.cache.has(training.STAFF_TRAINER_ROLE_ID)) {
          return interaction.reply({ content: `Only members with <@&${training.STAFF_TRAINER_ROLE_ID}> may submit results.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        }

        const scores = {};
        for (const [field, key, label] of [
          ['driving', 'driving', 'Driving'],
          ['spag', 'spag', 'SPaG'],
          ['modcall', 'modcallHandling', 'Modcall handling'],
          ['professionalism', 'professionalism', 'Professionalism']
        ]) {
          const parsed = parseScore(interaction.fields.getTextInputValue(field), label);
          if (!parsed.ok) return interaction.reply({ content: parsed.error, flags: MessageFlags.Ephemeral });
          scores[key] = parsed.value;
        }
        const notes = interaction.fields.getTextInputValue('notes').trim();
        const result = resultRaw.toLowerCase();
        const checklist = training.takePendingChecklist(training.pendingChecklistKey({ trainerId, trainingId, traineeId, result }));
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const session = await StaffTraining.findOne({
          guildId: interaction.guild.id,
          trainingId,
          trainerId,
          status: { $in: ['announced', 'completed'] },
          'attendees.traineeId': traineeId
        });
        if (!session) return interaction.editReply({ content: 'This training is no longer available for results.' });
        const latestTraining = await StaffTraining.findOne({
          guildId: interaction.guild.id,
          status: { $in: ['announced', 'completed'] },
          'attendees.traineeId': traineeId
        }).sort({ startAt: -1 });
        if (!latestTraining || latestTraining.trainingId !== trainingId) {
          return interaction.editReply({ content: 'A newer training exists for this trainee. Only the trainer from the latest training can submit the result.' });
        }
        const attendee = session.attendees.find(entry => entry.traineeId === traineeId);
        if (!attendee) return interaction.editReply({ content: 'This trainee was not signed up for your training.' });
        if (attendee.result) return interaction.editReply({ content: 'A result has already been submitted for this trainee.' });
        if (session.startAt.getTime() > Date.now()) return interaction.editReply({ content: 'This training has not started yet.' });

        const resultChannel = await interaction.guild.channels.fetch(training.TRAINING_RESULT_CHANNEL_ID).catch(() => null);
        if (!resultChannel?.isTextBased()) {
          return interaction.editReply({ content: `The training result channel <#${training.TRAINING_RESULT_CHANNEL_ID}> is unavailable.`, allowedMentions: { parse: [] } });
        }

        const trainee = await interaction.guild.members.fetch(traineeId).catch(() => null);
        if (!trainee) return interaction.editReply({ content: 'The trainee is no longer a member of this server.' });

        const addedRoleIds = [];
        const hadTraineeRole = trainee.roles.cache.has(training.TRAINEE_ROLE_ID);
        if (result === 'pass') {
          const roleIds = [training.STAFF_TEAM_ROLE_ID, training.MODERATION_TEAM_ROLE_ID, training.JUNIOR_MODERATOR_ROLE_ID];
          const roles = await Promise.all(roleIds.map(id => interaction.guild.roles.fetch(id).catch(() => null)));
          const missing = roles.filter(role => !role);
          if (missing.length) {
            return interaction.editReply({ content: 'One or more pass roles are unavailable. Check the configured Staff Team, Moderation Team, and Junior Moderator roles before submitting this result.' });
          }
          const toAdd = roleIds.filter(id => !trainee.roles.cache.has(id));
          try {
            if (toAdd.length) {
              await trainee.roles.add(toAdd, `Passed staff training ${trainingId}`);
              addedRoleIds.push(...toAdd);
            }
            if (hadTraineeRole) await trainee.roles.remove(training.TRAINEE_ROLE_ID, `Passed staff training ${trainingId}`);
          } catch (error) {
            if (addedRoleIds.length) await trainee.roles.remove(addedRoleIds, 'Training role assignment rolled back').catch(() => null);
            if (hadTraineeRole && !trainee.roles.cache.has(training.TRAINEE_ROLE_ID)) await trainee.roles.add(training.TRAINEE_ROLE_ID, 'Training role assignment rolled back').catch(() => null);
            return interaction.editReply({ content: `I could not update the trainee roles: ${error.message}. No result was saved; check the bot's role position and permissions.` });
          }
        }

        const submittedAt = new Date();
        const attendeeSet = {
          'attendees.$.result': result,
          'attendees.$.scores': scores,
          'attendees.$.trainerNotes': notes,
          'attendees.$.resultSubmittedAt': submittedAt,
        };
        if (checklist) attendeeSet['attendees.$.checklist'] = checklist;
        const updated = await StaffTraining.findOneAndUpdate({
          _id: session._id,
          trainerId,
          status: { $in: ['announced', 'completed'] },
          attendees: { $elemMatch: { traineeId, result: null } }
        }, {
          $set: {
            ...attendeeSet,
            status: 'completed',
            completedAt: session.completedAt || submittedAt
          }
        }, { new: true });

        if (!updated) {
          if (addedRoleIds.length) await trainee.roles.remove(addedRoleIds, 'Training result was not saved').catch(() => null);
          if (result === 'pass' && hadTraineeRole && !trainee.roles.cache.has(training.TRAINEE_ROLE_ID)) await trainee.roles.add(training.TRAINEE_ROLE_ID, 'Training result was not saved').catch(() => null);
          return interaction.editReply({ content: 'A result was already submitted or the session changed. The role update was rolled back.' });
        }

        const banners = await training.resolveTrainingBanners(interaction.guild).catch(() => null);
        const resultContainer = training.buildTrainingResultContainer({
          traineeId,
          trainerId,
          result,
          scores,
          notes,
          trainingId,
          checklist
        }, banners);
        const publicMessage = await resultChannel.send({
          components: [resultContainer],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { users: [...new Set([traineeId, trainerId])], parse: [] }
        }).catch(error => {
          console.error(`[Training] Could not post result ${trainingId}/${traineeId}:`, error.message);
          return null;
        });

        const dmSent = await trainee.send({
          components: [resultContainer],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] }
        }).then(() => true).catch(error => {
          console.error(`[Training] Could not DM results to ${traineeId}:`, error.message);
          return false;
        });

        const trainerDmSent = await interaction.user.send({
          components: [training.buildTrainingResultTrainerContainer({ traineeId, trainerId, result, scores, notes, trainingId, checklist }, banners)],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] }
        }).then(() => true).catch(error => {
          console.error(`[Training] Could not DM results to trainer ${trainerId}:`, error.message);
          return false;
        });

        const details = result === 'pass'
          ? 'Trainee role removed; Staff Team, Moderation Team, and Junior Moderator roles assigned.'
          : 'No roles were changed because the result was a fail.';
        return interaction.editReply({
          content: `Result saved for <@${traineeId}>. ${details} ${publicMessage ? `Posted in <#${resultChannel.id}>.` : 'The result channel post failed.'} ${dmSent ? 'Results were sent by DM.' : 'The trainee DM could not be delivered.'} ${trainerDmSent ? 'A copy was also DMd to you.' : 'Your DM copy could not be delivered.'}`,
          allowedMentions: { parse: [] }
        });
      } catch (error) {
        console.error('[Training] Result form failed:', error);
        const payload = { content: `Could not submit the training result: ${error.message}` };
        if (interaction.deferred || interaction.replied) return interaction.editReply(payload).catch(() => null);
        return interaction.reply({ ...payload, flags: MessageFlags.Ephemeral }).catch(() => null);
      }
    }
  }
];