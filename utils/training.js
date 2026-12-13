const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  TextDisplayBuilder
} = require('discord.js');

const StaffTraining = require('../models/StaffTraining');
const { resolveBannerUrl } = require('./bannerUrls');

const STAFF_TRAINER_ROLE_ID = '1509607296421068890';
const TRAINEE_ROLE_ID = '1459609014852784441';
const STAFF_TEAM_ROLE_ID = '1573703357091020811';
const MODERATION_TEAM_ROLE_ID = '1459609014475166025';
const JUNIOR_MODERATOR_ROLE_ID = '1482028541037252692';
const TRAINING_NOTICE_CHANNEL_ID = '1482131148552536064';
const TRAINING_REQUEST_CHANNEL_ID = '1482139710846402571';
const TRAINING_RESULT_CHANNEL_ID = '1482460045055758367';
const HANDBOOK_CHANNEL_ID = '1459609024507940974';
const TRAINING_TOP_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576574950960144384/Arkansas-training.png?ex=6b0d6b57&is=6b0c19d7&hm=4a65ac31d13ae3576e2df1e95d2597343f8277f4972c10a47253a4e32792897f&';
const TRAINING_BOTTOM_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';
const QUICK_JOIN_URL = 'https://www.roblox.com/games/start?placeId=2534724415&launchData=%7B%22psCode%22%3A%22WxBCy%22%7D';
const ATTEND_BUTTON_PREFIX = 'stafftraining_attend_';

function banner(url) {
  return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url));
}

// The hardcoded banner URLs above are signed CDN links that expire
// ~24h after upload — using them raw is why training banners kept
// disappearing. Heal them through bannerUrls (fresh URL from the
// banner channel, cached server-side); builders omit a gallery when
// its banner can't be resolved instead of posting a dead image.
async function resolveTrainingBanners(guild) {
  const [top, bottom] = await Promise.all([
    resolveBannerUrl(TRAINING_TOP_BANNER_URL, guild).catch(() => null),
    resolveBannerUrl(TRAINING_BOTTOM_BANNER_URL, guild).catch(() => null),
  ]);
  return { top, bottom };
}

function relativeTimestamp(date) {
  return `<t:${Math.floor(new Date(date).getTime() / 1000)}:R>`;
}

function trainingAnnouncementText(training) {
  const accepted = Number(training.capacity) || 0;
  const signedUp = (training.attendees || []).length;
  const spotsLeft = Math.max(0, accepted - signedUp);
  return `## Staff Training\n-# CC: <@&${TRAINEE_ROLE_ID}> | <@${training.trainerId}>\n` +
    `<@${training.trainerId}> has announced a staff training session. Review the details below. The session takes at least one hour, depending on the number of trainees and server conditions. Join the game within **5 minutes** before training starts.\n\n` +
    `**Information**\n` +
    `- Trainer: <@${training.trainerId}>\n` +
    `- Accepted trainees: ${accepted}\n` +
    `- Spots left: ${spotsLeft}\n` +
    `- Starts: ${relativeTimestamp(training.startAt)}\n\n` +
    `Not attending or arriving late without a valid reason may result in an infraction or removal from the staff team.`;
}

function buildTrainingAnnouncementContainer(training, banners) {
  const cancelled = training.status === 'cancelled' || training.status === 'expired';
  const container = new ContainerBuilder();
  if (banners?.top) container.addMediaGalleryComponents(banner(banners.top));
  const section = new SectionBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(cancelled
      ? `## Staff Training Cancelled\n-# This session is no longer accepting trainees.`
      : trainingAnnouncementText(training))
  );
  if (!cancelled) {
    section.setButtonAccessory(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Join in-game')
        .setEmoji({ id: '1509564053201223900', name: 'game' })
        .setURL(QUICK_JOIN_URL)
    );
  }
  container.addSectionComponents(section)
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

  const attendanceCount = new ButtonBuilder()
    .setStyle(ButtonStyle.Secondary)
    .setLabel(`Trainees: ${(training.attendees || []).length}/${training.capacity}`)
    .setCustomId(`stafftraining_count_${training.trainingId}`)
    .setDisabled(true);
  const attendButton = new ButtonBuilder()
    .setStyle(ButtonStyle.Success)
    .setLabel('Attend Training')
    .setEmoji({ id: '1509563971190001764', name: 'members' })
    .setCustomId(`${ATTEND_BUTTON_PREFIX}${training.trainingId}`)
    .setDisabled(cancelled || (training.attendees || []).length >= training.capacity);

  container.addActionRowComponents(new ActionRowBuilder().addComponents(attendanceCount, attendButton))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  if (banners?.bottom) container.addMediaGalleryComponents(banner(banners.bottom));
  return container;
}

function buildTrainingRequestContainer({ requesterId, requestedAt }, banners) {
  const section = new SectionBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Staff training request\n-# CC: <@&${STAFF_TRAINER_ROLE_ID}> | <@${requesterId}>\n` +
      `Requested ${relativeTimestamp(requestedAt)}\n\n` +
      `<@${requesterId}> has requested staff training. If you are available to host one, use \`/training announce\`.`
    ))
    .setButtonAccessory(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel('Join in-game')
        .setURL(QUICK_JOIN_URL)
    );
  const container = new ContainerBuilder();
  if (banners?.top) container.addMediaGalleryComponents(banner(banners.top));
  container.addSectionComponents(section)
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  if (banners?.bottom) container.addMediaGalleryComponents(banner(banners.bottom));
  return container;
}

function buildTrainingCancellationContainer({ trainerId, trainingId }, banners) {
  const container = new ContainerBuilder();
  if (banners?.top) container.addMediaGalleryComponents(banner(banners.top));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## Staff Training Cancelled\n` +
      `Unfortunately, <@${trainerId}> had to cancel this training. Another session will be announced soon. Please wait for the next training notice.\n\n` +
      `**Training ID:** \`${trainingId}\``
    ))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  if (banners?.bottom) container.addMediaGalleryComponents(banner(banners.bottom));
  return container;
}

// End-of-training trainer checklist. The trainer must work through
// these items for every attendee when submitting a result (bot:
// select the items NOT met before the score modal; web: tick boxes
// on the attendee row). Stored per attendee as checklist {key: bool}.
const TRAINING_CHECKLIST_ITEMS = [
  { key: 'ontime', label: 'Arrived on time & stayed for the full training' },
  { key: 'instructions', label: 'Followed trainer instructions' },
  { key: 'driving', label: 'Driving met the required standard' },
  { key: 'spag', label: 'SPaG was acceptable' },
  { key: 'modcall', label: 'Modcall handling demonstrated' },
  { key: 'professionalism', label: 'Professionalism & conduct throughout' },
  { key: 'rules', label: 'Understands key rules (RDM/VDM/SEV, scenes)' },
];
function checklistFromNotMet(notMet = []) {
  const out = {};
  for (const item of TRAINING_CHECKLIST_ITEMS) out[item.key] = !notMet.includes(item.key);
  return out;
}
function checklistSummaryLines(checklist) {
  if (!checklist) return [];
  const met = TRAINING_CHECKLIST_ITEMS.filter((i) => checklist[i.key]);
  const missed = TRAINING_CHECKLIST_ITEMS.filter((i) => checklist[i.key] === false);
  const lines = [`> Checklist: ${met.length}/${TRAINING_CHECKLIST_ITEMS.length} met`];
  if (missed.length) lines.push(`> Not met: ${missed.map((i) => i.label).join('; ')}`);
  return lines;
}
// Pending checklist selections between the bot's checklist select
// menu and the score modal (in-memory; 15-minute TTL).
const _pendingChecklists = new Map();
function pendingChecklistKey({ trainerId, trainingId, traineeId, result }) {
  return `${trainerId}|${trainingId}|${traineeId}|${result}`;
}
function setPendingChecklistNotMet(key, notMetKeys) {
  const now = Date.now();
  for (const [k, v] of _pendingChecklists) if (now - v.at > 15 * 60 * 1000) _pendingChecklists.delete(k);
  _pendingChecklists.set(key, { notMet: [...(notMetKeys || [])], at: now });
}
function takePendingChecklist(key) {
  const pending = _pendingChecklists.get(key);
  _pendingChecklists.delete(key);
  if (!pending || Date.now() - pending.at > 15 * 60 * 1000) return null;
  return checklistFromNotMet(pending.notMet);
}

function buildTrainingResultContainer({ traineeId, trainerId, result, scores, notes, trainingId, checklist }, banners) {
  const passed = result === 'pass';
  const status = passed ? 'Passed' : 'Failed';
  const lines = [
    `## Staff Training Results\n-# CC: <@${traineeId}> | <@${trainerId}>`,
    `<@${traineeId}>, you have reached the end of this training. Your result and score breakdown are below.`,
    '<:divider_White:1482034782891147435>'.repeat(8),
    '**Information**',
    `> Status: ${status}`,
    `> Driving: ${scores.driving}/10`,
    `> SPaG: ${scores.spag}/10`,
    `> Modcall handling: ${scores.modcallHandling}/10`,
    `> Professionalism: ${scores.professionalism}/10`,
    ...checklistSummaryLines(checklist),
    `> Trainer notes: ${notes || 'No additional notes provided.'}`,
    ''
  ];
  if (passed) {
    lines.push(`Congratulations on passing your **Staff Training**. Head to <#${HANDBOOK_CHANNEL_ID}>, review the handbook, and get started.`);
  } else {
    lines.push('You did not pass this session. Please review the trainer notes and arrange another training with the Staff Training Team.');
  }
  lines.push('', `**Training ID:** \`${trainingId}\``);

  const container = new ContainerBuilder();
  if (banners?.top) container.addMediaGalleryComponents(banner(banners.top));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  if (banners?.bottom) container.addMediaGalleryComponents(banner(banners.bottom));
  return container;
}

function buildTrainingResultTrainerContainer({ traineeId, trainerId, result, scores, notes, trainingId, checklist }, banners) {
  const passed = result === 'pass';
  const status = passed ? 'Passed' : 'Failed';
  const lines = [
    `## Training Result Recorded\n-# CC: <@${traineeId}> | <@${trainerId}>`,
    `A training result has been recorded for <@${traineeId}>:\n`,
    '**Information**',
    `> Status: ${status}`,
    `> Driving: ${scores.driving}/10`,
    `> SPaG: ${scores.spag}/10`,
    `> Modcall handling: ${scores.modcallHandling}/10`,
    `> Professionalism: ${scores.professionalism}/10`,
    ...checklistSummaryLines(checklist),
    `> Trainer notes: ${notes || 'No additional notes provided.'}`,
    '',
    `**Training ID:** \`${trainingId}\``
  ];
  const container = new ContainerBuilder();
  if (banners?.top) container.addMediaGalleryComponents(banner(banners.top));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  if (banners?.bottom) container.addMediaGalleryComponents(banner(banners.bottom));
  return container;
}

async function refreshAnnouncement(guild, training) {
  const channel = await guild.channels.fetch(training.channelId).catch(() => null);
  const message = channel && training.messageId
    ? await channel.messages.fetch(training.messageId).catch(() => null)
    : null;
  if (!message) return false;
  const banners = await resolveTrainingBanners(guild).catch(() => null);
  await message.edit({
    components: [buildTrainingAnnouncementContainer(training, banners)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
  });
  return true;
}

async function getWeeklyTrainingCount(guildId, trainerId, weekStart, weekEnd) {
  const now = new Date();
  return StaffTraining.countDocuments({
    guildId,
    trainerId,
    startAt: { $gte: weekStart, $lt: weekEnd, $lte: now },
    'attendees.0': { $exists: true },
    $or: [
      { status: 'completed', completedAt: { $ne: null } },
      { status: 'announced' }
    ]
  });
}

module.exports = {
  STAFF_TRAINER_ROLE_ID,
  TRAINEE_ROLE_ID,
  STAFF_TEAM_ROLE_ID,
  MODERATION_TEAM_ROLE_ID,
  JUNIOR_MODERATOR_ROLE_ID,
  TRAINING_NOTICE_CHANNEL_ID,
  TRAINING_REQUEST_CHANNEL_ID,
  TRAINING_RESULT_CHANNEL_ID,
  HANDBOOK_CHANNEL_ID,
  QUICK_JOIN_URL,
  ATTEND_BUTTON_PREFIX,
  resolveTrainingBanners,
  buildTrainingAnnouncementContainer,
  buildTrainingRequestContainer,
  buildTrainingCancellationContainer,
  buildTrainingResultContainer,
  buildTrainingResultTrainerContainer,
  TRAINING_CHECKLIST_ITEMS,
  checklistFromNotMet,
  checklistSummaryLines,
  pendingChecklistKey,
  setPendingChecklistNotMet,
  takePendingChecklist,
  refreshAnnouncement,
  getWeeklyTrainingCount
};
