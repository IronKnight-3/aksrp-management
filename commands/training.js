const crypto = require('crypto');
const {
  SlashCommandBuilder,
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  MessageFlags,
  StringSelectMenuBuilder,
  ButtonBuilder,
  ButtonStyle
} = require('discord.js');
const StaffTraining = require('../models/StaffTraining');
const TrainingRequestCooldown = require('../models/TrainingRequestCooldown');
const erlc = require('../utils/erlc');
const training = require('../utils/training');
const sessionManagement = require('../modules-packages/sessionManagement');
const { getGuildConfig } = require('../utils/guildConfig');

const REQUEST_COOLDOWN_MS = 60 * 60 * 1000;
const MAX_TRAINING_CAPACITY = 40;

function hasRole(member, roleId) {
  return !!member?.roles?.cache?.has(roleId);
}

function trainingResultModal(trainingId, traineeId, trainerId, result) {
  const modal = new ModalBuilder()
    .setCustomId(`stafftraining_result_${trainingId}_${traineeId}_${trainerId}_${result}`)
    .setTitle(`Training Result · ${result === 'pass' ? 'Pass' : 'Fail'}`);
  const scoreInputs = [
    ['driving', 'Driving score (1-10)'],
    ['spag', 'SPaG score (1-10)'],
    ['modcall', 'Modcall handling (1-10)'],
    ['professionalism', 'Professionalism (1-10)']
  ];
  for (const [id, label] of scoreInputs) {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId(id)
        .setLabel(label)
        .setStyle(TextInputStyle.Short)
        .setMinLength(1)
        .setMaxLength(2)
        .setRequired(true)
    ));
  }
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder()
      .setCustomId('notes')
      .setLabel('Trainer notes (optional)')
      .setStyle(TextInputStyle.Paragraph)
      .setMaxLength(800)
      .setRequired(false)
  ));
  return modal;
}

async function handleAnnounce(interaction) {
  if (!hasRole(interaction.member, training.STAFF_TRAINER_ROLE_ID)) {
    return interaction.reply({ content: `Only members with <@&${training.STAFF_TRAINER_ROLE_ID}> may announce training.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const capacity = interaction.options.getInteger('accepted-trainees', true);
  const startDelayMinutes = interaction.options.getInteger('starts-in-minutes', true);

  const existing = await StaffTraining.findOne({
    guildId: interaction.guild.id,
    trainerId: interaction.user.id,
    status: 'announced',
    startAt: { $gt: new Date(Date.now() - 24 * 60 * 60 * 1000) }
  }).sort({ startAt: -1 });
  if (existing) {
    return interaction.editReply({ content: `You already have an open training announcement: <#${existing.channelId}> · <t:${Math.floor(existing.startAt.getTime() / 1000)}:R>. Cancel it or complete it before announcing another.` });
  }

  let serverInfo;
  try {
    serverInfo = await erlc.getServerInfo(interaction.guild.id, { Players: true });
  } catch (error) {
    return interaction.editReply({ content: `I could not verify the ER:LC player count: ${error.message}` });
  }
  const currentPlayers = Number(serverInfo?.CurrentPlayers);
  const playerCount = serverInfo?.CurrentPlayers != null && Number.isFinite(currentPlayers)
    ? currentPlayers
    : Array.isArray(serverInfo?.Players) ? serverInfo.Players.length : null;
  const guildCfg = await getGuildConfig(interaction.guild.id).catch(() => null);
  const cfgMin = Number(guildCfg?.settings?.trainingMinPlayers);
  const minPlayers = Number.isFinite(cfgMin) && guildCfg?.settings?.trainingMinPlayers != null ? Math.max(0, Math.min(500, Math.floor(cfgMin))) : 30;
  if (playerCount === null) return interaction.editReply({ content: `The ER:LC API did not return a player list, so I cannot verify the ${minPlayers}-player minimum.` });
  if (playerCount < minPlayers) return interaction.editReply({ content: `Training announcements require at least ${minPlayers} players in ER:LC. The server currently has ${playerCount}.` });

  const channel = await interaction.guild.channels.fetch(training.TRAINING_NOTICE_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) return interaction.editReply({ content: `The training notices channel <#${training.TRAINING_NOTICE_CHANNEL_ID}> is unavailable.` });

  const trainingId = crypto.randomBytes(5).toString('hex').toUpperCase();
  const record = await StaffTraining.create({
    guildId: interaction.guild.id,
    trainingId,
    trainerId: interaction.user.id,
    channelId: channel.id,
    startAt: new Date(Date.now() + startDelayMinutes * 60 * 1000),
    capacity,
    attendees: []
  });

  try {
    const banners = await training.resolveTrainingBanners(interaction.guild).catch(() => null);
    const message = await channel.send({
      components: [training.buildTrainingAnnouncementContainer(record, banners)],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { roles: [training.TRAINEE_ROLE_ID], users: [interaction.user.id], parse: [] }
    });
    record.messageId = message.id;
    await record.save();
    return interaction.editReply({ content: `Training announced in <#${channel.id}>. Training ID: \`${trainingId}\`; ${playerCount} players are currently in ER:LC.` });
  } catch (error) {
    await StaffTraining.deleteOne({ _id: record._id }).catch(() => null);
    return interaction.editReply({ content: `The training announcement could not be sent: ${error.message}` });
  }
}

async function handleResult(interaction) {
  if (!hasRole(interaction.member, training.STAFF_TRAINER_ROLE_ID)) {
    return interaction.reply({ content: `Only members with <@&${training.STAFF_TRAINER_ROLE_ID}> may submit training results.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }

  const trainee = interaction.options.getUser('trainee', true);
  const result = interaction.options.getString('result', true);
  const session = await StaffTraining.findOne({
    guildId: interaction.guild.id,
    status: { $in: ['announced', 'completed'] },
    'attendees.traineeId': trainee.id
  }).sort({ startAt: -1 });
  if (!session || session.trainerId !== interaction.user.id) {
    return interaction.reply({ content: `${trainee} is not waiting for a result from you. Only the trainer from the trainee's latest training can submit it.`, flags: MessageFlags.Ephemeral, allowedMentions: { users: [] } });
  }
  const attendee = session.attendees.find(entry => entry.traineeId === trainee.id);
  if (attendee?.result) return interaction.reply({ content: `A result has already been submitted for ${trainee} in this training.`, flags: MessageFlags.Ephemeral, allowedMentions: { users: [] } });
  if (session.startAt.getTime() > Date.now()) {
    return interaction.reply({ content: `This training has not started yet. It starts <t:${Math.floor(session.startAt.getTime() / 1000)}:R>.`, flags: MessageFlags.Ephemeral });
  }
  // End-of-training checklist first: the trainer selects anything the
  // trainee did NOT meet (empty = all met), then continues to the
  // score modal. The selection is held in utils/training.js pending
  // state and consumed by the modal submit handler.
  const checklistSelect = new StringSelectMenuBuilder()
    .setCustomId(`stafftraining_checklist_select_${session.trainingId}_${trainee.id}_${result}`)
    .setPlaceholder('Select checklist items NOT met (skip if all met)')
    .setMinValues(0)
    .setMaxValues(training.TRAINING_CHECKLIST_ITEMS.length)
    .addOptions(training.TRAINING_CHECKLIST_ITEMS.map((item) => ({ label: item.label.slice(0, 100), value: item.key })));
  return interaction.reply({
    content: `End-of-training checklist for <@${trainee.id}> - select anything they did **not** meet, then press Continue. Leave the selection empty if everything was met.`,
    components: [
      new ActionRowBuilder().addComponents(checklistSelect),
      new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`stafftraining_checklist_continue_${session.trainingId}_${trainee.id}_${result}`).setLabel('Continue to scores').setStyle(ButtonStyle.Primary)),
    ],
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] }
  });
}

async function handleCancel(interaction) {
  if (!hasRole(interaction.member, training.STAFF_TRAINER_ROLE_ID)) {
    return interaction.reply({ content: `Only members with <@&${training.STAFF_TRAINER_ROLE_ID}> may cancel training.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const current = await StaffTraining.findOne({
    guildId: interaction.guild.id,
    trainerId: interaction.user.id,
    status: 'announced'
  }).sort({ startAt: -1 });
  if (!current) return interaction.editReply({ content: 'You do not have an open training announcement to cancel.' });

  const cancelled = await StaffTraining.findOneAndUpdate(
    { _id: current._id, status: 'announced' },
    { $set: { status: 'cancelled', cancelledAt: new Date() } },
    { new: true }
  );
  if (!cancelled) return interaction.editReply({ content: 'That training was already cancelled or completed.' });

  await training.refreshAnnouncement(interaction.guild, cancelled).catch(error => {
    console.error(`[Training] Could not update cancelled announcement ${cancelled.trainingId}:`, error.message);
  });

  const banners = await training.resolveTrainingBanners(interaction.guild).catch(() => null);
  const noticeChannel = await interaction.guild.channels.fetch(training.TRAINING_NOTICE_CHANNEL_ID).catch(() => null);
  let noticeSent = false;
  if (noticeChannel?.isTextBased()) {
    noticeSent = !!await noticeChannel.send({
      components: [training.buildTrainingCancellationContainer({ trainerId: interaction.user.id, trainingId: cancelled.trainingId }, banners)],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [interaction.user.id], parse: [] }
    }).catch(error => {
      console.error(`[Training] Could not post cancellation notice ${cancelled.trainingId}:`, error.message);
      return null;
    });
  }

  let dmSent = 0;
  let dmFailed = 0;
  for (const attendee of cancelled.attendees) {
    const member = await interaction.guild.members.fetch(attendee.traineeId).catch(() => null);
    if (!member) { dmFailed++; continue; }
    const sent = await member.send({
      components: [training.buildTrainingCancellationContainer({ trainerId: interaction.user.id, trainingId: cancelled.trainingId }, banners)],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] }
    }).then(() => true).catch(() => false);
    if (sent) dmSent++; else dmFailed++;
  }

  return interaction.editReply({
    content: `Training \`${cancelled.trainingId}\` was cancelled. Public notice: ${noticeSent ? 'sent' : 'failed'}. Attendee DMs: ${dmSent} sent, ${dmFailed} failed.`
  });
}

async function handleRequest(interaction) {
  if (!hasRole(interaction.member, training.TRAINEE_ROLE_ID)) {
    return interaction.reply({ content: `Only members with <@&${training.TRAINEE_ROLE_ID}> may request staff training.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
  const sessionActive = await sessionManagement.isSessionStartupActive(interaction.guild.id).catch(() => false);
  if (!sessionActive) {
    return interaction.reply({ content: 'Training requests are available only while a Session Management startup is active.', flags: MessageFlags.Ephemeral });
  }
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const now = new Date();
  let cooldown = await TrainingRequestCooldown.findOne({ guildId: interaction.guild.id, userId: interaction.user.id });
  if (cooldown && now.getTime() - cooldown.lastRequestedAt.getTime() < REQUEST_COOLDOWN_MS) {
    const nextAt = new Date(cooldown.lastRequestedAt.getTime() + REQUEST_COOLDOWN_MS);
    return interaction.editReply({ content: `You can request another training <t:${Math.floor(nextAt.getTime() / 1000)}:R>.` });
  }

  const previousRequestAt = cooldown?.lastRequestedAt || null;
  if (cooldown) {
    const updated = await TrainingRequestCooldown.findOneAndUpdate(
      { _id: cooldown._id, lastRequestedAt: previousRequestAt },
      { $set: { lastRequestedAt: now } },
      { new: true }
    );
    if (!updated) {
      cooldown = await TrainingRequestCooldown.findOne({ guildId: interaction.guild.id, userId: interaction.user.id });
      const nextAt = cooldown ? new Date(cooldown.lastRequestedAt.getTime() + REQUEST_COOLDOWN_MS) : new Date(Date.now() + REQUEST_COOLDOWN_MS);
      return interaction.editReply({ content: `You can request another training <t:${Math.floor(nextAt.getTime() / 1000)}:R>.` });
    }
  } else {
    try {
      await TrainingRequestCooldown.create({ guildId: interaction.guild.id, userId: interaction.user.id, lastRequestedAt: now });
    } catch (error) {
      if (error.code !== 11000) throw error;
      return interaction.editReply({ content: `You can request another training <t:${Math.floor((Date.now() + REQUEST_COOLDOWN_MS) / 1000)}:R>.` });
    }
  }

  const channel = await interaction.guild.channels.fetch(training.TRAINING_REQUEST_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) {
    if (previousRequestAt) await TrainingRequestCooldown.updateOne({ guildId: interaction.guild.id, userId: interaction.user.id, lastRequestedAt: now }, { $set: { lastRequestedAt: previousRequestAt } }).catch(() => null);
    else await TrainingRequestCooldown.deleteOne({ guildId: interaction.guild.id, userId: interaction.user.id, lastRequestedAt: now }).catch(() => null);
    return interaction.editReply({ content: `The training request channel <#${training.TRAINING_REQUEST_CHANNEL_ID}> is unavailable.`, allowedMentions: { parse: [] } });
  }

  const banners = await training.resolveTrainingBanners(interaction.guild).catch(() => null);
  const sent = await channel.send({
    components: [training.buildTrainingRequestContainer({ requesterId: interaction.user.id, requestedAt: now }, banners)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { roles: [training.STAFF_TRAINER_ROLE_ID], users: [interaction.user.id], parse: [] }
  }).catch(async error => {
    console.error('[Training] Could not post a request:', error.message);
    if (previousRequestAt) await TrainingRequestCooldown.updateOne({ guildId: interaction.guild.id, userId: interaction.user.id, lastRequestedAt: now }, { $set: { lastRequestedAt: previousRequestAt } }).catch(() => null);
    else await TrainingRequestCooldown.deleteOne({ guildId: interaction.guild.id, userId: interaction.user.id, lastRequestedAt: now }).catch(() => null);
    return null;
  });
  if (!sent) return interaction.editReply({ content: 'The training request could not be posted. Please try again.' });
  return interaction.editReply({ content: `Your training request was sent to <#${channel.id}>.` });
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('training')
    .setDescription('Announce staff training, submit results, request training, or cancel a session.')
    .setDMPermission(false)
    .addSubcommand(sub => sub.setName('announce')
      .setDescription('Announce a training session and open a capped trainee list.')
      .addIntegerOption(option => option.setName('accepted-trainees').setDescription('Maximum number of trainees accepted').setMinValue(1).setMaxValue(MAX_TRAINING_CAPACITY).setRequired(true))
      .addIntegerOption(option => option.setName('starts-in-minutes').setDescription('How many minutes from now the training begins').setMinValue(5).setMaxValue(180).setRequired(true)))
    .addSubcommand(sub => sub.setName('result')
      .setDescription('Open a score form for a trainee from your latest training.')
      .addUserOption(option => option.setName('trainee').setDescription('The trainee you trained').setRequired(true))
      .addStringOption(option => option.setName('result').setDescription('Whether the trainee passed or failed').setRequired(true)
        .addChoices({ name: 'Pass', value: 'pass' }, { name: 'Fail', value: 'fail' })))
    .addSubcommand(sub => sub.setName('request')
      .setDescription('Request staff training during an active session (once per hour).'))
    .addSubcommand(sub => sub.setName('cancel')
      .setDescription('Cancel your open training announcement and notify attendees.')),

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    try {
      if (subcommand === 'announce') return await handleAnnounce(interaction);
      if (subcommand === 'result') return await handleResult(interaction);
      if (subcommand === 'request') return await handleRequest(interaction);
      if (subcommand === 'cancel') return await handleCancel(interaction);
    } catch (error) {
      console.error(`[Training] /training ${subcommand} failed:`, error);
      const response = { content: 'The training command could not be completed. Please try again or contact an administrator.' };
      if (interaction.deferred || interaction.replied) return interaction.editReply(response).catch(() => null);
      return interaction.reply({ ...response, flags: MessageFlags.Ephemeral }).catch(() => null);
    }
  },

  trainingResultModal
};
