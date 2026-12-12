const {
  SlashCommandBuilder, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MediaGalleryBuilder, MediaGalleryItemBuilder
} = require('discord.js');
const StaffFeedback = require('../models/StaffFeedback');
const { classifyFeedback } = require('../utils/feedbackCheck');

const FEEDBACK_CHANNEL_ID = '1459609016043835404';
const STAFF_ROLE_ID = '1459609014865236034';

// --- BANNER CONFIGURATION ---
const TOP_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576574952184881212/Arkansas-feedback.png?ex=6b0d6b57&is=6b0c19d7&hm=bddcbc60dc606872dc1614bd6376b48355dd25883eeca39e81ed3940f15e1f09&';
const BOTTOM_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';
// -------------------------------

function buildStatusContainer(accentColor, title, body) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
}

function buildFeedbackContainer({ feedbackId, staffId, submitterId, rating, note }) {
  const container = new ContainerBuilder();

  // 1. Optional Top Media Gallery Banner
  if (TOP_BANNER_URL && TOP_BANNER_URL.trim() !== '') {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(TOP_BANNER_URL)
      )
    );
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  }

  // 2. Core Feedback Content
  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:staff:1535976101682090005> Staff Feedback`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> **Staff Member:** <@${staffId}>\n` +
        `> **Rating:** \`${rating}/5\`\n` +
        `> **Feedback ID:** \`${feedbackId}\``
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(note)
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Submitted by <@${submitterId}>.`)
    );

  // 3. Optional Bottom Media Gallery Banner
  if (BOTTOM_BANNER_URL && BOTTOM_BANNER_URL.trim() !== '') {
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(BOTTOM_BANNER_URL)
      )
    );
  }

  return container;
}

module.exports = {
  buildFeedbackContainer,
  FEEDBACK_CHANNEL_ID,
  STAFF_ROLE_ID,

  data: new SlashCommandBuilder()
    .setName('feedback')
    .setDescription('Leave feedback for a staff member.')
    .addUserOption(opt =>
      opt.setName('staff').setDescription('The staff member you want to rate').setRequired(true)
    )
    .addIntegerOption(opt =>
      opt.setName('rating')
        .setDescription('Rating from 1 (poor) to 5 (excellent)')
        .setRequired(true)
        .addChoices(
          { name: '1 - Poor', value: 1 },
          { name: '2 - Fair', value: 2 },
          { name: '3 - Good', value: 3 },
          { name: '4 - Very Good', value: 4 },
          { name: '5 - Excellent', value: 5 }
        )
    )
    .addStringOption(opt =>
      opt.setName('note').setDescription('Your feedback note').setRequired(true).setMaxLength(1000)
    ),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetUser = interaction.options.getUser('staff');
    const rating = interaction.options.getInteger('rating');
    const note = interaction.options.getString('note');

    if (targetUser.id === interaction.user.id) {
      return interaction.editReply({
        components: [buildStatusContainer(0xED4245, '<a:xmark:1482372774684000306> Not Allowed', `You can't leave feedback for yourself.`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (targetUser.bot) {
      return interaction.editReply({
        components: [buildStatusContainer(0xED4245, '<a:xmark:1482372774684000306> Not Allowed', `You can't leave feedback for a bot.`)],
        flags: MessageFlags.IsComponentsV2
      });
    }

    const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember || !targetMember.roles.cache.has(STAFF_ROLE_ID)) {
      return interaction.editReply({
        components: [buildStatusContainer(
          0xED4245, '<a:xmark:1482372774684000306> Not A Valid Target',
          `${targetUser} isn't a staff member who can receive feedback.`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    const aiResult = await classifyFeedback(note, rating).catch(() => null);
    if (aiResult && aiResult.genuine === false) {
      return interaction.editReply({
        components: [buildStatusContainer(
          0xED4245, '<a:xmark:1482372774684000306> Feedback Not Posted',
          `This didn't look like genuine feedback, so it wasn't posted.\n\n` +
          `**Reason:** ${aiResult.reasoning || 'Not a sincere piece of feedback.'}\n\n` +
          `If this was a mistake, try rephrasing it to explain what happened more clearly.`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    const channel = await interaction.guild.channels.fetch(FEEDBACK_CHANNEL_ID).catch(() => null);
    if (!channel) {
      return interaction.editReply({
        components: [buildStatusContainer(
          0xED4245, '<a:xmark:1482372774684000306> Channel Misconfig',
          `The designated feedback channel <#${FEEDBACK_CHANNEL_ID}> was not found.`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    const feedbackId = `FB-${Date.now().toString(36).toUpperCase()}`;
    const sentMsg = await channel.send({
      components: [buildFeedbackContainer({ feedbackId, staffId: targetUser.id, submitterId: interaction.user.id, rating, note })],
      flags: MessageFlags.IsComponentsV2
    }).catch(() => null);

    if (!sentMsg) {
      return interaction.editReply({
        components: [buildStatusContainer(
          0xED4245, '<a:xmark:1482372774684000306> Failed To Post',
          `Something went wrong posting your feedback to <#${FEEDBACK_CHANNEL_ID}>. Try again shortly.`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    await StaffFeedback.create({
      feedbackId,
      staffId: targetUser.id,
      submitterId: interaction.user.id,
      rating,
      note,
      messageId: sentMsg.id,
      channelId: channel.id
    }).catch(err => console.error('DB Error saving staff feedback:', err));

    return interaction.editReply({
      components: [buildStatusContainer(
        0x57F287, '<a:checkmark:1482036290022015014> Feedback Submitted',
        `Your feedback for ${targetUser} was submitted to <#${FEEDBACK_CHANNEL_ID}>.`
      )],
      flags: MessageFlags.IsComponentsV2
    });
  }
};