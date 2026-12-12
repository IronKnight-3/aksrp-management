const { 
  SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MediaGalleryBuilder, MediaGalleryItemBuilder
} = require('discord.js');
const Suggestion = require('../models/Suggestion');
const { classifySuggestion } = require('../utils/suggestionCheck');
const { denyMissingRole } = require('../utils/permissions');

const SUGGESTIONS_CHANNEL_ID = '1459609016043835403';
const MANAGER_ROLE_ID = '1482023429719724225';

// --- BANNER CONFIGURATION ---
const TOP_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576574951757189180/Arkansas-innovation.png?ex=6b0d6b57&is=6b0c19d7&hm=b73edeb03e428d23482613c8b02e04dffdeefde23fc78552a2720df9412b9bc5&';
const BOTTOM_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';
// -------------------------------

function buildStatusContainer(accentColor, title, body) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
}

function buildSuggestionContainer(suggestion) {
  const statusColor = suggestion.status === 'approved' ? 0x57F287
    : suggestion.status === 'denied' ? 0xED4245
    : 0x5865F2;

  const statusLabel = suggestion.status === 'approved'
    ? '<a:checkmark:1482036290022015014> **Approved**'
    : suggestion.status === 'denied'
    ? '<a:xmark:1482372774684000306> **Denied**'
    : '<:hazard:1516053028258451456> **Pending Review**';

  const container = new ContainerBuilder()
    ;

  if (TOP_BANNER_URL && TOP_BANNER_URL.trim() !== '') {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(TOP_BANNER_URL)
      )
    );
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  }

  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:directive:1516048006699548794> New Suggestion`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> **<:members:1509563971190001764> Suggested By:** <@${suggestion.userId}>\n` +
        `> **<:folder:1509564562322751719> Suggestion ID:** \`${suggestion.suggestionId}\`\n` +
        `> **Status:** ${statusLabel}`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(suggestion.content)
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**<:dot:1515840430938259588> Upvotes:** \`${suggestion.upvotes.length}\`    ` +
        `**<:dot:1515840430938259588> Downvotes:** \`${suggestion.downvotes.length}\``
      )
    );

  if (suggestion.status !== 'pending' && suggestion.actionReason) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**<:staff:1535976101682090005> ${suggestion.status === 'approved' ? 'Approved' : 'Denied'} By:** ` +
        `<@${suggestion.actionedBy}>\n**Reason:** ${suggestion.actionReason}`
      )
    );
  } else if (suggestion.status !== 'pending') {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**<:staff:1535976101682090005> ${suggestion.status === 'approved' ? 'Approved' : 'Denied'} By:** <@${suggestion.actionedBy}>`
      )
    );
  }

  container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

  const voteRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`suggestion_vote_up_${suggestion.suggestionId}`)
      .setLabel(`Upvote (${suggestion.upvotes.length})`)
      .setStyle(ButtonStyle.Success)
      .setDisabled(suggestion.status !== 'pending'),
    new ButtonBuilder()
      .setCustomId(`suggestion_vote_down_${suggestion.suggestionId}`)
      .setLabel(`Downvote (${suggestion.downvotes.length})`)
      .setStyle(ButtonStyle.Danger)
      .setDisabled(suggestion.status !== 'pending')
  );
  container.addActionRowComponents(voteRow);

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

async function handleCreate(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const content = interaction.options.getString('suggestion');

  const aiResult = await classifySuggestion(content).catch(() => null);
  if (aiResult && aiResult.relevant === false) {
    return interaction.editReply({
      components: [buildStatusContainer(
        0xED4245,
        '<a:xmark:1482372774684000306> Suggestion Not Posted',
        `This doesn't look related to ER:LC or the server, so it wasn't posted to <#${SUGGESTIONS_CHANNEL_ID}>.\n\n` +
        `**Reason:** ${aiResult.reasoning || 'Not relevant to the server or ER:LC.'}\n\n` +
        `If this was a mistake, try rephrasing it to be more specific about what you'd like changed or added.`
      )],
      flags: MessageFlags.IsComponentsV2
    });
  }

  const channel = await interaction.guild.channels.fetch(SUGGESTIONS_CHANNEL_ID).catch(() => null);
  if (!channel) {
    return interaction.editReply({
      components: [buildStatusContainer(
        0xED4245, '<a:xmark:1482372774684000306> Channel Misconfig',
        `The designated suggestions channel <#${SUGGESTIONS_CHANNEL_ID}> was not found.`
      )],
      flags: MessageFlags.IsComponentsV2
    });
  }

  const suggestionId = `SUGG-${Date.now().toString(36).toUpperCase()}`;
  const suggestionData = {
    suggestionId,
    userId: interaction.user.id,
    content,
    status: 'pending',
    upvotes: [],
    downvotes: []
  };

  const sentMsg = await channel.send({
    components: [buildSuggestionContainer(suggestionData)],
    flags: MessageFlags.IsComponentsV2
  }).catch(() => null);

  if (!sentMsg) {
    return interaction.editReply({
      components: [buildStatusContainer(
        0xED4245, '<a:xmark:1482372774684000306> Failed To Post',
        `Something went wrong posting your suggestion to <#${SUGGESTIONS_CHANNEL_ID}>. Try again shortly.`
      )],
      flags: MessageFlags.IsComponentsV2
    });
  }

  const savedDoc = await Suggestion.create({ ...suggestionData, messageId: sentMsg.id, channelId: channel.id }).catch(err => {
    console.error('DB Error saving suggestion:', err);
    return null;
  });

  if (!savedDoc) {
    await sentMsg.delete().catch(() => null);
    return interaction.editReply({
      components: [buildStatusContainer(
        0xED4245, '<a:xmark:1482372774684000306> Database Error',
        `Failed to save suggestion to the database. Please try again shortly.`
      )],
      flags: MessageFlags.IsComponentsV2
    });
  }

  return interaction.editReply({
    components: [buildStatusContainer(
      0x57F287, '<a:checkmark:1482036290022015014> Suggestion Submitted',
      `Your suggestion \`${suggestionId}\` was posted to <#${SUGGESTIONS_CHANNEL_ID}>.`
    )],
    flags: MessageFlags.IsComponentsV2
  });
}

async function handleSuggestionVote(interaction, direction) {
  await interaction.deferUpdate();

  const suggestionId = interaction.customId.replace(`suggestion_vote_${direction}_`, '');
  let suggestionDoc = await Suggestion.findOne({ suggestionId });

  if (!suggestionDoc) {
    try {
      suggestionDoc = await Suggestion.create({
        suggestionId,
        userId: interaction.user.id,
        content: 'Suggestion content recovered automatically.',
        status: 'pending',
        upvotes: [],
        downvotes: [],
        messageId: interaction.message.id,
        channelId: SUGGESTIONS_CHANNEL_ID
      });
    } catch (err) {
      console.error('Suggestion auto-recovery failed:', err);
      return interaction.followUp({ content: 'This suggestion no longer exists.', flags: MessageFlags.Ephemeral }).catch(() => null);
    }
  }

  if (suggestionDoc.status !== 'pending') {
    return interaction.followUp({ content: 'Voting is closed on this suggestion.', flags: MessageFlags.Ephemeral }).catch(() => null);
  }

  const userId = interaction.user.id;
  const isUp = direction === 'up';
  const alreadyOnThisSide = isUp ? suggestionDoc.upvotes.includes(userId) : suggestionDoc.downvotes.includes(userId);

  if (alreadyOnThisSide) {
    if (isUp) suggestionDoc.upvotes = suggestionDoc.upvotes.filter(id => id !== userId);
    else suggestionDoc.downvotes = suggestionDoc.downvotes.filter(id => id !== userId);
  } else {
    if (isUp) {
      suggestionDoc.upvotes.push(userId);
      suggestionDoc.downvotes = suggestionDoc.downvotes.filter(id => id !== userId);
    } else {
      suggestionDoc.downvotes.push(userId);
      suggestionDoc.upvotes = suggestionDoc.upvotes.filter(id => id !== userId);
    }
  }

  await suggestionDoc.save().catch(() => null);

  return interaction.editReply({
    components: [buildSuggestionContainer(suggestionDoc)],
    flags: MessageFlags.IsComponentsV2
  });
}

async function handleAdminDecision(interaction, status) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const suggestionId = interaction.options.getString('id');
  const reason = interaction.options.getString('reason');

  const suggestionDoc = await Suggestion.findOne({ suggestionId });
  if (!suggestionDoc) {
    return interaction.editReply({
      components: [buildStatusContainer(0xED4245, '<a:xmark:1482372774684000306> Not Found', `No suggestion found with ID \`${suggestionId}\`.`)],
      flags: MessageFlags.IsComponentsV2
    });
  }

  suggestionDoc.status = status;
  suggestionDoc.actionedBy = interaction.user.id;
  suggestionDoc.actionReason = reason || null;
  await suggestionDoc.save().catch(() => null);

  if (suggestionDoc.channelId && suggestionDoc.messageId) {
    const channel = await interaction.guild.channels.fetch(suggestionDoc.channelId).catch(() => null);
    const message = channel ? await channel.messages.fetch(suggestionDoc.messageId).catch(() => null) : null;
    if (message) {
      await message.edit({ components: [buildSuggestionContainer(suggestionDoc)], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    }
  }

  return interaction.editReply({
    components: [buildStatusContainer(
      status === 'approved' ? 0x57F287 : 0xED4245,
      status === 'approved' ? '<a:checkmark:1482036290022015014> Suggestion Approved' : '<a:xmark:1482372774684000306> Suggestion Denied',
      `\`${suggestionId}\` has been marked as **${status}**.`
    )],
    flags: MessageFlags.IsComponentsV2
  });
}

async function handleAdminDelete(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const suggestionId = interaction.options.getString('id');
  const suggestionDoc = await Suggestion.findOne({ suggestionId });

  if (!suggestionDoc) {
    return interaction.editReply({
      components: [buildStatusContainer(0xED4245, '<a:xmark:1482372774684000306> Not Found', `No suggestion found with ID \`${suggestionId}\`.`)],
      flags: MessageFlags.IsComponentsV2
    });
  }

  if (suggestionDoc.channelId && suggestionDoc.messageId) {
    const channel = await interaction.guild.channels.fetch(suggestionDoc.channelId).catch(() => null);
    const message = channel ? await channel.messages.fetch(suggestionDoc.messageId).catch(() => null) : null;
    if (message) await message.delete().catch(() => null);
  }

  await Suggestion.deleteOne({ suggestionId }).catch(() => null);

  return interaction.editReply({
    components: [buildStatusContainer(
      0x57F287, '<a:checkmark:1482036290022015014> Suggestion Deleted',
      `\`${suggestionId}\` has been permanently deleted.`
    )],
    flags: MessageFlags.IsComponentsV2
  });
}

module.exports = {
  buildSuggestionContainer,
  handleSuggestionVote,
  SUGGESTIONS_CHANNEL_ID,
  MANAGER_ROLE_ID,

  data: new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Submit or manage server suggestions.')
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Submit a new suggestion for the server.')
        .addStringOption(opt =>
          opt.setName('suggestion').setDescription('Your suggestion').setRequired(true).setMaxLength(1000)
        )
    )
    .addSubcommandGroup(group =>
      group.setName('admin')
        .setDescription('Manage suggestions (staff only).')
        .addSubcommand(sub =>
          sub.setName('approve')
            .setDescription('Approve a suggestion.')
            .addStringOption(opt => opt.setName('id').setDescription('Suggestion ID').setRequired(true))
            .addStringOption(opt => opt.setName('reason').setDescription('Optional note').setRequired(false))
        )
        .addSubcommand(sub =>
          sub.setName('deny')
            .setDescription('Deny a suggestion.')
            .addStringOption(opt => opt.setName('id').setDescription('Suggestion ID').setRequired(true))
            .addStringOption(opt => opt.setName('reason').setDescription('Optional reason').setRequired(false))
        )
        .addSubcommand(sub =>
          sub.setName('delete')
            .setDescription('Permanently delete a suggestion.')
            .addStringOption(opt => opt.setName('id').setDescription('Suggestion ID').setRequired(true))
        )
    ),

  async execute(interaction) {
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand();

    if (group === 'admin') {
      if (!interaction.member.roles.cache.has(MANAGER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, MANAGER_ROLE_ID);
      }

      if (sub === 'approve') return handleAdminDecision(interaction, 'approved');
      if (sub === 'deny') return handleAdminDecision(interaction, 'denied');
      if (sub === 'delete') return handleAdminDelete(interaction);
    }

    if (sub === 'create') return handleCreate(interaction);
  }
};