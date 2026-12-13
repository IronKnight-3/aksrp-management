const crypto = require('crypto');
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags,
  ModalBuilder, SectionBuilder, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder,
  TextInputBuilder, TextInputStyle
} = require('discord.js');
const ApplicationSubmission = require('../models/ApplicationSubmission');
const Verification = require('../models/Verification');
const { getGuildConfig } = require('./guildConfig');
const { APPLICATION_TYPES, RESULT_CHANNEL_ID, buildApplicationResultContainer, hasRoleOrHigher, REVIEW_ROLE_ID } = require('./applicationDefinitions');
const { resolveBannerUrl } = require('./bannerUrls');

const PANEL_CHANNEL_ID = '1573729808183992410';
const SUBMISSION_CHANNEL_ID = '1573724988719235082';
const TOP_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576574950536515824/Arkansas-application.png?ex=6b0d6b57&is=6b0c19d7&hm=bebed77999d90ee0af350c05337eff9d5f8479bac8c5244783ce69b776b999c2&';
const BOTTOM_BANNER_URL = process.env.APPLICATION_BOTTOM_BANNER_URL || 'https://i.ibb.co/m5zMgn6K/Arkansas-footer.png';
const DIVIDER = '<:divider_White:1482034782891147435>'.repeat(12);
function applicantDM(text) {
  return { components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))], flags: MessageFlags.IsComponentsV2 };
}
function privateReply(interaction, content) {
  if (interaction.deferred || interaction.replied) return interaction.editReply({ content });
  return interaction.reply(interaction.guild
    ? { content, flags: MessageFlags.Ephemeral }
    : { content });
}
const TYPES = {
  erlc_staff: { label: 'Staff', buttonLabel: 'Apply now!', emoji: { id: '1509875805424058368', name: 'pin' }, description: 'The **AKSRP Staff Team** moderates our in-game ER:LC server. Help maintain fair gameplay, support the community, and continue developing your skills.' },
  discord_staff: { label: 'Discord Staff', buttonLabel: 'Apply now', emoji: { id: '1509875805424058368', name: 'pin' }, description: 'The **AKSRP Discord Staff Team** helps keep our community safe by moderating the server and responding to member concerns.' },
  partnership_manager: { label: 'Partnership Manager', buttonLabel: 'Apply now!', emoji: { id: '1509875805424058368', name: 'pin' }, description: '**Partnership Managers** help AKSRP grow by building and maintaining partnerships with active, like-minded communities.' }
};

const QUESTIONS = {
  erlc_staff: [
    { key: 'roblox', label: 'Roblox Username and User ID', min: 20, max: 150, required: true },
    { key: 'discord', label: 'Discord Username and User ID', min: 20, max: 150, required: true },
    { key: 'standout', label: 'What sets you apart?', min: 50, max: 300, required: true },
    { key: 'experience', label: 'Past experience (optional)', min: 0, max: 1000, required: false, note: 'Leave blank if you have no past experience.' },
    { key: 'rdm', label: 'What is RDM?', min: 1, max: 100, required: true, expected: 'random death match' },
    { key: 'vdm', label: 'What is VDM?', min: 1, max: 100, required: true, expected: 'vehicle death match' },
    { key: 'ua', label: 'What is UA?', min: 1, max: 100, required: true, expected: 'unrealistic avatar' },
    { key: 'modcall', label: 'How would you handle this modcall?', min: 50, max: 500, required: true, prompt: 'You arrive on a chaotic mod scene where people are talking over each other. How would you handle it?' },
    { key: 'notes', label: 'Any notes? (optional)', min: 0, max: 1000, required: false }
  ],
  discord_staff: [
    { key: 'discord', label: 'Discord Username and User ID', min: 20, max: 150, required: true },
    { key: 'why', label: 'Why do you want to become Discord Staff?', min: 50, max: 300, required: true },
    { key: 'standout', label: 'What sets you apart?', min: 50, max: 300, required: true },
    { key: 'history', label: 'Prior moderation history? (Yes/No)', min: 2, max: 3, required: true },
    { key: 'argument', label: 'How would you handle a major argument?', min: 50, max: 400, required: true },
    { key: 'notes', label: 'Experience or notes (optional)', min: 0, max: 1000, required: false }
  ],
  partnership_manager: [
    { key: 'discord', label: 'Discord Username and User ID', min: 20, max: 150, required: true },
    { key: 'why', label: 'Why become a Partnership Manager?', min: 30, max: 300, required: true },
    { key: 'requirements', label: 'If a server does not meet our requirements, what would you do?', min: 50, max: 500, required: true }
  ]
};

function banner(url) { return new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(url)); }
function applicationIsClosed(applicationsState, key) {
  if (!applicationsState) return false;
  if (applicationsState.enabled === false) return true;
  return Array.isArray(applicationsState.disabledTypes) && applicationsState.disabledTypes.includes(key);
}
async function buildPanel(applicationsState, guild) {
  const state = applicationsState?.applications || applicationsState || null;
  const closedKeys = Object.keys(TYPES).filter((key) => applicationIsClosed(state, key));
  const allClosed = closedKeys.length === Object.keys(TYPES).length;
  const intro = allClosed
    ? `## AKSRP Application Panel\n${DIVIDER}\n> **Applications are currently closed.** We're not accepting applications for any team right now - please check back later. Thank you for your interest in AKSRP!`
    : `## AKSRP Application Panel\n${DIVIDER}\n> Welcome to the **AKSRP** application panel. We're glad you're interested in joining our team and building your career with us. ${closedKeys.length ? '**Some teams are currently closed** - their buttons are greyed out below.' : 'Review the teams below and select **Apply now** to get started.'}`;
  const container = new ContainerBuilder();
  const topBanner = await resolveBannerUrl(TOP_BANNER_URL, guild).catch(() => null);
  if (topBanner) container.addMediaGalleryComponents(banner(topBanner));
  container
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(intro));
  for (const [key, type] of Object.entries(TYPES)) {
    const closed = applicationIsClosed(state, key);
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
    container.addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### <:arrow_right:1515840416107466853>  ${type.label} Team${closed ? ' · **Closed**' : ''}\n${type.description}${closed ? '\n**Applications for this team are currently closed.**' : ''}`
      ))
      .setButtonAccessory(new ButtonBuilder().setCustomId(`application_start_${key}`).setLabel(closed ? 'Closed' : type.buttonLabel).setEmoji(type.emoji).setStyle(ButtonStyle.Secondary).setDisabled(closed)));
  }
  container.addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '-# By submitting an application, you agree to our [Rules and Guidelines](https://discord.com/channels/1459609014475166024/1459609015381131436) and the [Discord Terms of Service](https://discord.com/terms).'
    ));
  const bottomBanner = await resolveBannerUrl(BOTTOM_BANNER_URL, guild).catch(() => null);
  if (bottomBanner) container.addMediaGalleryComponents(banner(bottomBanner));
  return container;
}

async function findApplicationPanelMessage(channel) {
  let before = undefined;
  let scanned = 0;
  while (scanned < 500) {
    const msgs = await channel.messages.fetch(before ? { limit: 100, before } : { limit: 100 }).catch(() => null);
    if (!msgs?.size) return null;
    scanned += msgs.size;
    const hit = msgs.find((m) => m.author?.id === channel.client.user.id && JSON.stringify(m.components || []).includes('application_start_'));
    if (hit) return hit;
    before = msgs.last()?.id;
    if (!before) return null;
  }
  return null;
}

async function refreshApplicationPanel(guild) {
  try {
    const { getBotControl } = require('./botControl');
    const control = await getBotControl(guild.id);
    const channel = await guild.channels.fetch(PANEL_CHANNEL_ID).catch(() => null);
    if (!channel?.isTextBased()) return false;
    const panel = await findApplicationPanelMessage(channel).catch(() => null);
    if (!panel) {
      // Panel was deleted (or buried >500 messages deep): repost fresh
      // instead of leaving applications impossible to start. The new
      // panel lands at the bottom of the channel, so later scans find
      // it immediately and this can't duplicate repeatedly.
      const posted = await channel.send({ components: [await buildPanel(control, guild)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      if (posted) {
        console.warn('[Applications] panel message was missing - reposted a fresh application panel.');
        return true;
      }
      console.error('[Applications] panel refresh: panel missing and repost failed. Post a fresh panel with -applicationpanel.');
      return false;
    }
    await panel.edit({ components: [await buildPanel(control, guild)], flags: MessageFlags.IsComponentsV2 })
      .catch(err => console.error('[Applications] panel edit failed:', err.message));
    return true;
  } catch (err) {
    console.error('[Applications] panel refresh failed:', err.message);
    return false;
  }
}

function buildPromptContainer(doc, questionIndex, { answered = false } = {}) {
  const question = QUESTIONS[doc.type][questionIndex];
  const canResubmit = ['roblox', 'discord'].includes(question.key);
  return new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
    `## ${TYPES[doc.type].label} Application\n${DIVIDER}\n` +
    `Question **${questionIndex + 1}/${QUESTIONS[doc.type].length}**\n\n` +
    `**${question.prompt || question.label}**\n` +
    `${question.required ? 'Required' : 'Optional'} · ${question.min}-${question.max} characters` +
    (question.note ? `\n-# ${question.note}` : '')
  )).addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`application_answer_${doc.type}_${doc.id}_${questionIndex}`).setLabel(answered ? (canResubmit ? 'Edit answer' : 'Submitted') : 'Answer').setStyle(answered && !canResubmit ? ButtonStyle.Secondary : ButtonStyle.Primary).setDisabled(answered && !canResubmit),
      new ButtonBuilder().setCustomId(`application_cancel_${doc.id}`).setLabel('Cancel application').setStyle(ButtonStyle.Danger)
  ));
}

function buildAnswerModal(type, submissionId, questionIndex, promptMessageId) {
  const question = QUESTIONS[type]?.[questionIndex];
  if (!question) throw new Error('Application question is unavailable.');
  return new ModalBuilder().setCustomId(`application_answer_modal_${type}_${submissionId}_${questionIndex}_${promptMessageId || '0'}`)
    .setTitle(`Application · ${questionIndex + 1}/${QUESTIONS[type].length}`)
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId('answer').setLabel(question.label.slice(0, 45))
      .setStyle(question.max > 100 ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setMinLength(question.required ? question.min : 0).setMaxLength(question.max).setRequired(question.required)
      .setPlaceholder(question.note?.slice(0, 100) || 'Enter your answer')));
}

async function screenApplication(doc) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) return { decision: 'review', reason: 'AI screening is not configured.' };
  const content = Object.entries(doc.answers || {}).map(([key, value]) => `${key}: ${value}`).join('\n');
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b', max_tokens: 220,
        messages: [
          { role: 'system', content: 'Screen Discord staff applications. Return only JSON: {"decision":"clear|low_effort|troll|racism|review","confidence":0.0,"reason":"brief"}. Only use low_effort or troll for unmistakable nonsense, repeated filler, or openly unserious answers. Use racism only for clear racist slurs or discriminatory content. Ambiguous cases must be review. Never judge grammar, spelling, dialect, disability, or answer length alone as trolling.' },
          { role: 'user', content: `Application type: ${TYPES[doc.type].label}\nAnswers:\n${content}` }
        ] })
    });
    if (!response.ok) return { decision: 'review', reason: `AI screening unavailable (HTTP ${response.status}).` };
    const raw = (await response.json()).choices?.[0]?.message?.content?.trim();
    if (!raw) return { decision: 'review', reason: 'AI screening returned no result.' };
    const result = JSON.parse(raw.replace(/^```(?:json)?\s*|```\s*$/g, '').trim());
    if (!['clear', 'low_effort', 'troll', 'racism', 'review'].includes(result.decision)) return { decision: 'review', reason: 'AI screening returned an invalid result.' };
    return { decision: result.decision, confidence: Number(result.confidence) || 0, reason: String(result.reason || '').slice(0, 500) };
  } catch (error) {
    console.error('[Applications] AI screening fault:', error.message);
    return { decision: 'review', reason: 'AI screening failed; sent for staff review.' };
  }
}

async function forwardRacismToAutomod(guild, doc, screening) {
  const AutomodCase = require('../models/AutomodCase');
  const { buildAlertContainer } = require('./automod');
  const config = await getGuildConfig(guild.id);
  const channel = config.channels?.automodLog ? await guild.channels.fetch(config.channels.automodLog).catch(() => null) : null;
  if (!channel?.isTextBased()) return false;
  const caseId = `APP-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const text = Object.entries(doc.answers || {}).map(([key, value]) => `${key}: ${value}`).join('\n').slice(0, 1800);
  const notifyRoleIds = config.roles?.moderationRoles || [];
  const record = await AutomodCase.create({
    caseId, userId: doc.applicantId, channelId: 'application-dm', messageContent: text,
    category: 'hate_speech_racism', severity: 'high', reasoning: screening.reason || 'Racist content detected in a submitted application.',
    proposedAction: 'ban', quarantined: false, preQuarantineRoles: []
  });
  const posted = await channel.send({
    components: [buildAlertContainer({ caseId, authorMention: `<@${doc.applicantId}>`, authorId: doc.applicantId,
      channelMention: 'Application DM', content: text, category: 'hate_speech_racism', severity: 'high',
      reasoning: screening.reason || 'Racist content detected in a submitted application.', proposedAction: 'ban',
      status: 'pending', messageDeleted: false, quarantined: false, notifyRoleIds })],
    flags: MessageFlags.IsComponentsV2, allowedMentions: { roles: notifyRoleIds, users: [doc.applicantId] }
  }).catch(error => { console.error('[Applications] Could not forward a racism alert to AutoMod:', error.message); return null; });
  if (posted) { record.messageId = posted.id; await record.save(); return true; }
  return false;
}

async function buildSubmissionContainer(doc, applicant, guild) {
  const typeInfo = APPLICATION_TYPES[doc.type];
  const robloxAnswer = doc.answers?.roblox || '';
  const typedRobloxId = robloxAnswer.match(/\b\d{5,20}\b/)?.[0];
  const verifiedId = String(doc.verifiedRoblox?.robloxId || '');
  const robloxId = /^\d{5,20}$/.test(verifiedId) ? verifiedId : typedRobloxId;
  const robloxName = robloxId === verifiedId ? doc.verifiedRoblox?.username : null;
  const robloxLine = robloxId
    ? `${robloxName ? `**${robloxName}** · ` : ''}[Roblox profile](https://www.roblox.com/users/${robloxId}/profile) · ID \`${robloxId}\`${robloxName ? ' · **Verified**' : ''}`
    : 'Not provided';
  const container = new ContainerBuilder();
  const topBanner = await resolveBannerUrl(TOP_BANNER_URL, guild).catch(() => null);
  if (topBanner) container.addMediaGalleryComponents(banner(topBanner));
  container
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## New Application\n-# CC: <@&${REVIEW_ROLE_ID}>\n<@${applicant.id}> has submitted a **${typeInfo.label}**. Review the answers below.\n\n` +
      `### Application\n> Applicant: <@${applicant.id}>\n> Discord user ID: \`${applicant.id}\`\n> Roblox: ${robloxLine}\n\n` +
      `**Application questions**`
    ));
  const answerBlocks = QUESTIONS[doc.type].map((question, index) =>
    `**${index + 1}. ${question.prompt || question.label}**\n${doc.answers?.[question.key] || '*No answer provided*'}`
  );
  for (let i = 0; i < answerBlocks.length; i += 3) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(answerBlocks.slice(i, i + 3).join('\n\n')));
  }
  const reviewed = doc.status === 'reviewed';
  const decisionLabel = doc.decision === 'approved' ? 'Approved' : doc.decision === 'denied' ? 'Denied' : 'Reviewed';
  const reviewComponents = reviewed
    ? [new ButtonBuilder().setCustomId(`application_review_status_${doc.id}`).setLabel(decisionLabel)
      .setStyle(doc.decision === 'approved' ? ButtonStyle.Success : doc.decision === 'denied' ? ButtonStyle.Danger : ButtonStyle.Secondary).setDisabled(true)]
    : [new ButtonBuilder().setCustomId(`application_review_pass_${doc.id}`).setLabel('Pass').setEmoji({ id: '1515840419848786012', name: 'check_mark' }).setStyle(ButtonStyle.Success).setDisabled(doc.status !== 'submitted'),
      new ButtonBuilder().setCustomId(`application_review_fail_${doc.id}`).setLabel('Fail').setEmoji({ id: '1515840442023805089', name: 'shield1' }).setStyle(ButtonStyle.Danger).setDisabled(doc.status !== 'submitted')];
  reviewComponents.push(new ButtonBuilder().setCustomId(`application_open_ticket_${doc.id}`).setLabel('Open Ticket with Applicant').setEmoji({ id: '1515840433547116685', name: 'id_card' }).setStyle(ButtonStyle.Secondary).setDisabled(!!doc.ticketId));
  container.addActionRowComponents(new ActionRowBuilder().addComponents(reviewComponents)).addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# Application ID: \`${doc.id}\` · AI screening: **${doc.screening?.decision || 'review'}**`));
  const bottomBanner = await resolveBannerUrl(BOTTOM_BANNER_URL, guild).catch(() => null);
  if (bottomBanner) container.addMediaGalleryComponents(banner(bottomBanner));
  return container;
}

async function submitApplication(guild, doc, applicant) {
  const screening = await screenApplication(doc);
  doc.screening = screening;
  if ((screening.decision === 'low_effort' || screening.decision === 'troll') && screening.confidence >= 0.95) {
    doc.status = 'ai_rejected';
    doc.reviewReason = `Automatic screening: ${screening.reason}`;
    doc.reviewedAt = new Date();
    await doc.save();
    await decideApplication(guild, { applicantId: applicant.id, reviewerId: guild.client.user.id, type: doc.type, approved: false, reason: doc.reviewReason, automatic: true });
    return { rejected: true };
  }
  if (screening.decision === 'racism') {
    const forwarded = await forwardRacismToAutomod(guild, doc, screening).catch(error => {
      console.error('[Applications] AutoMod forwarding failed:', error); return false;
    });
    screening.forwardedToAutomod = forwarded;
    doc.markModified('screening');
  }
  const verification = await Verification.findOne({ discordId: applicant.id }).lean().catch(() => null);
  const verifiedRobloxId = String(verification?.robloxId || '');
  if (/^\d{5,20}$/.test(verifiedRobloxId)) {
    const resolved = await require('./erlc').resolveRobloxId(verifiedRobloxId).catch(() => null);
    doc.verifiedRoblox = { robloxId: verifiedRobloxId, username: resolved?.name || null };
  }
  doc.status = 'submitted';
  doc.submittedAt = new Date();
  await doc.save();
  const channel = await guild.channels.fetch(SUBMISSION_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) throw new Error(`Application review channel ${SUBMISSION_CHANNEL_ID} is unavailable.`);
  const message = await channel.send({ components: [await buildSubmissionContainer(doc, applicant, guild)], flags: MessageFlags.IsComponentsV2,
    allowedMentions: { users: [applicant.id], roles: [REVIEW_ROLE_ID] } });
  doc.reviewMessageId = message.id;
  doc.reviewChannelId = channel.id;
  await doc.save();
  return { rejected: false, message };
}

async function decideApplication(guild, { applicantId, reviewerId, type, approved, reason, automatic = false }) {
  const typeInfo = APPLICATION_TYPES[type];
  if (approved) {
    const blacklist = await require('./infractions').getActiveBlacklist(guild.id, applicantId).catch(() => null);
    if (blacklist) return { ok: false, error: `This applicant is blacklisted from staff applications (Case #${blacklist.caseNumber || 'unknown'}).` };
    const member = await guild.members.fetch(applicantId).catch(() => null);
    if (!member) return { ok: false, error: 'Applicant is no longer in the server; no roles were assigned.' };
    const botMember = guild.members.me;
    const assignable = typeInfo.roleIds.map(id => guild.roles.cache.get(id)).filter(role => role && role.position < botMember.roles.highest.position);
    if (assignable.length !== typeInfo.roleIds.length) return { ok: false, error: 'One or more application roles are missing or above the bot role. No result was applied.' };
    await member.roles.add(assignable, `Application approved by ${reviewerId}`);
  }
  const resultChannel = await guild.channels.fetch(RESULT_CHANNEL_ID).catch(() => null);
  if (!resultChannel?.isTextBased()) return { ok: false, error: `Application results channel ${RESULT_CHANNEL_ID} is unavailable.` };
  const resultContainer = await buildApplicationResultContainer({ approved, applicantId, reviewerId, typeLabel: typeInfo.label, guild });
  await resultChannel.send({ components: [resultContainer], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [...new Set([applicantId, reviewerId])] } }); // Set: Discord rejects the same ID twice (e.g. someone reviewing their own application)
  const applicant = await guild.client.users.fetch(applicantId).catch(() => null);
  if (applicant) {
    const text = approved
      ? `Congratulations! Your **${typeInfo.label}** for **${guild.name}** has been approved.`
      : `Your **${typeInfo.label}** for **${guild.name}** was not approved at this time.`;
    const dm = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `# ${approved ? '<a:checkmark:1482036290022015014>' : '<a:xmark:1482372774684000306>'} Application ${approved ? 'Approved' : 'Denied'}\n${text}\n> Reviewed by: <@${reviewerId}>\n> Reason: ${reason || 'No reason provided.'}`
    ));
    await applicant.send({ components: [dm], flags: MessageFlags.IsComponentsV2 }).catch(err => console.error('[Applications] Result DM failed:', err.message));
  }
  return { ok: true, automatic };
}

async function beginApplication(guild, applicant, type) {
  {
    const { getBotControl } = require('./botControl');
    const control = await getBotControl(guild.id).catch(() => null);
    const appsState = control?.applications || null;
    if (appsState && (appsState.enabled === false || (Array.isArray(appsState.disabledTypes) && appsState.disabledTypes.includes(type)))) {
      return { ok: false, error: appsState.enabled === false ? 'Applications are currently closed. Please check back later.' : 'Applications for this team are currently closed. Please check back later.' };
    }
  }
  const existing = await ApplicationSubmission.findOne({ guildId: guild.id, applicantId: applicant.id, status: 'in_progress' });
  if (existing) {
    try {
      const currentIndex = Math.min(existing.questionIndex, QUESTIONS[existing.type].length - 1);
      await applicant.send({ components: [buildPromptContainer(existing, currentIndex)], flags: MessageFlags.IsComponentsV2 });
      return { ok: true, resumed: true };
    } catch {
      return { ok: false, error: 'You already have an application in progress, but I could not DM the current question. Enable server-member DMs and try again.' };
    }
  }
  const doc = await ApplicationSubmission.create({ guildId: guild.id, applicantId: applicant.id, type, answers: {}, questionIndex: 0 });
  try {
    await applicant.send({ components: [buildPromptContainer(doc, 0)], flags: MessageFlags.IsComponentsV2 });
    return { ok: true, doc };
  } catch {
    await doc.deleteOne().catch(() => null);
    return { ok: false, error: 'I could not DM you. Enable server-member DMs and click Apply again.' };
  }
}

async function answerQuestion(interaction, doc, questionIndex, promptMessageId) {
  const questions = QUESTIONS[doc.type];
  const question = questions?.[questionIndex];
  const isIdentityQuestion = question && ['roblox', 'discord'].includes(question.key);
  const isIdentityCorrection = isIdentityQuestion && doc.answers?.[question.key] !== undefined && doc.questionIndex > questionIndex;
  if (doc.status !== 'in_progress' || doc.applicantId !== interaction.user.id || !question || (doc.questionIndex !== questionIndex && !isIdentityCorrection)) {
    return privateReply(interaction, 'This application form is no longer current. Continue from your latest bot DM.');
  }
  const answer = interaction.fields.getTextInputValue('answer').trim();
  if (question.required && answer.length < question.min) return privateReply(interaction, `Please provide at least ${question.min} characters.`);
  if (answer.length > question.max) return privateReply(interaction, `Keep your answer within ${question.max} characters.`);
  if (question.expected && answer.toLowerCase().replace(/[^a-z]/g, '') !== question.expected.replace(/[^a-z]/g, '')) {
    return privateReply(interaction, `That answer is incorrect. Please answer with **${question.expected}** and try again.`);
  }
  if (question.key === 'history' && !['yes', 'no'].includes(answer.toLowerCase())) {
    return privateReply(interaction, 'Please answer Yes or No.');
  }
  doc.answers = { ...(doc.answers || {}), [question.key]: answer };
  if (!isIdentityCorrection) doc.questionIndex += 1;
  await doc.save();
  if (promptMessageId && promptMessageId !== '0') {
    const dm = await interaction.user.createDM().catch(() => null);
    const originalPrompt = dm ? await dm.messages.fetch(promptMessageId).catch(() => null) : null;
    if (originalPrompt) {
      await originalPrompt.edit({ components: [buildPromptContainer(doc, questionIndex, { answered: true })], flags: MessageFlags.IsComponentsV2 }).catch(error => {
        console.error('[Applications] Could not disable submitted answer button:', error.message);
      });
    }
  }
  if (isIdentityCorrection) {
    return privateReply(interaction, 'Your account details have been updated. You can edit this answer again before submitting your application.');
  }
  if (doc.questionIndex < questions.length) {
    try {
      await interaction.user.send({ components: [buildPromptContainer(doc, doc.questionIndex)], flags: MessageFlags.IsComponentsV2 });
    } catch {
      return privateReply(interaction, 'Your answer was saved, but I could not send the next question. Enable server-member DMs, then click Apply again to resume.');
    }
    return privateReply(interaction, `Saved. Check your DMs for question ${doc.questionIndex + 1}.`);
  }
  await privateReply(interaction, 'Your answers are submitted for screening. I will DM you when the review is ready.');
  const guild = await interaction.client.guilds.fetch(doc.guildId);
  const applicant = await guild.client.users.fetch(doc.applicantId).catch(() => null);
  if (!applicant) {
    doc.status = 'abandoned';
    await doc.save();
    return;
  }
  try {
    const result = await submitApplication(guild, doc, applicant);
    if (result.rejected) return applicant.send(applicantDM('<a:xmark:1482372774684000306> Your application was automatically declined because the screening found clearly unserious or troll answers. If this was incorrect, please open a High Rank ticket.')).catch(() => null);
    return applicant.send(applicantDM('<a:checkmark:1482036290022015014> Your application has been submitted to the High Rank team for review.')).catch(() => null);
  } catch (error) {
    console.error('[Applications] Submission failed:', error);
    await doc.updateOne({ $set: { status: 'in_progress', questionIndex: questions.length - 1 } }).catch(() => null);
    return applicant.send(applicantDM('<a:xmark:1482372774684000306> I could not submit your application due to an internal error. Please contact a High Rank member.')).catch(() => null);
  }
}

module.exports = {
  PANEL_CHANNEL_ID, SUBMISSION_CHANNEL_ID, REVIEW_ROLE_ID, TYPES, QUESTIONS,
  buildPanel, buildPromptContainer, buildAnswerModal, buildSubmissionContainer,
  beginApplication, answerQuestion, decideApplication, hasRoleOrHigher, refreshApplicationPanel
};