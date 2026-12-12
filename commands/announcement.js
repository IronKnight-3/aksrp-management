const { 
  SlashCommandBuilder, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ChannelSelectMenuBuilder, StringSelectMenuBuilder, ChannelType,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

const announcementDrafts = new Map();

const MANAGER_ROLE_ID = '1482023429719724225';

function buildStatusContainer(accentColor, title, body) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}`))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
}

function buildAnnouncementContainer(content, pingType = 'none') {
  const container = new ContainerBuilder()
    ; // Neutral dark gray sidebar color

  if (pingType === 'everyone') {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent('@everyone')
    );
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  } else if (pingType === 'here') {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent('@here')
    );
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  }

  container
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:directive:1516048006699548794> Server Announcement`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(content)
    );

  return container;
}

// Groq's "Compound" models have live web search built directly into the
// hosted inference (no separate search API/key needed — just the same
// GROQ_API_KEY this bot already uses) — that's what lets the announcement
// writer actually look things up instead of writing from static training
// knowledge. Verify this model slug against
// https://console.groq.com/docs/model/compound-beta if announcements start
// coming back with a fetch failure; Groq occasionally renames/rotates
// these. Falls back to the plain (non-searching) model on any failure
// rather than the whole command breaking.
const RESEARCH_MODEL = process.env.GROQ_ANNOUNCEMENT_MODEL || 'compound-beta';
const FALLBACK_MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

// Every custom emoji this bot's other commands already use in this exact
// server — the AI is restricted to picking from this real, verified list
// rather than inventing `<:name:id>` codes that don't exist here (which
// would just render as broken text). Not every one of these fits an
// announcement's tone; the prompt tells it to use judgment on which do.
const SERVER_EMOJIS = [
  '<:announcement:1509563789992005652>', '<:directive:1516048006699548794>', '<:staff:1535976101682090005>',
  '<:cheers:1515840421727834214>', '<:confetti:1515840427251597332>', '<:wave1:1515840445530374196>',
  '<:shield1:1515840442023805089>', '<:hazard:1516053028258451456>', '<:document:1515840428996562946>',
  '<:roblox:1509564878560690356>', '<:robux:1515840439452696586>', '<:members:1509563971190001764>',
  '<:cmgt:1516048706707914903>', '<:partnerships:1516048354449031281>', '<:id_card:1515840433547116685>',
  '<:folder:1509564562322751719>', '<:internet:1509564951487057970>', '<:WIFI:1509564205131628704>',
  '<:plane:1515840437091303557>', '<:clock_var_2:1515840425628270653>', '<:dot_Blue:1516055559219187732>',
  '<:dot:1515840430938259588>', '<:arrow_right:1515840416107466853>', '<:check_mark:1515840419848786012>',
  '<:divider_White:1482034782891147435>', '<:Arkansas_Logo:1576645425304183095>>',
  '<a:checkmark:1482036290022015014>', '<a:xmark:1482372774684000306>'
];

const SYSTEM_PROMPT =
  `You are the dedicated announcement writer for  Arkansas State, an Emergency Response: ` +
  `Liberty County (ER:LC) Roblox roleplay community on Discord — a serious, well-run staff team covering ` +
  `police/fire/EMS roleplay, staff shifts, and community events. Every announcement you write is ONLY about ` +
  `this server: ER:LC gameplay/updates relevant to it, ASRP community news, events, staff/policy notices, ` +
  `or Roblox platform changes that actually affect it. Never write generic filler that could apply to any ` +
  `Discord server, and never invent server-specific details (event dates, staff names, exact numbers) that ` +
  `weren't given to you or found via research — leave a clear placeholder like [DATE] instead of guessing.\n\n` +
  `RESEARCH FIRST: if the announcement concerns something with real current facts behind it — an ER:LC/Roblox ` +
  `update, a game version, a real-world event, patch notes, or anything else that could be stale in your ` +
  `training data — actually look it up before writing, and reflect what you actually found (version numbers, ` +
  `dates, specific changes) rather than vague generalities. If you can't find something concrete, say less ` +
  `about it rather than inventing specifics.\n\n` +
  `TONE: Professional and polished — this represents the server's leadership. Confident and clear, never ` +
  `casual/meme-y, never overly salesy. Clean Discord markdown (## headers, **bold**, > quotes, bullet lists) ` +
  `structured so it's easy to skim.\n\n` +
  `EMOJIS: You may use custom emojis to add life to the announcement, but ONLY exact codes from this list — ` +
  `never invent your own, since a made-up code just renders as broken text: ${SERVER_EMOJIS.join(' ')}. Use ` +
  `them sparingly and purposefully (a header icon, a bullet marker), not scattered everywhere.\n\n` +
  `Return ONLY the announcement text itself — no preamble, no "here's your announcement", no commentary about ` +
  `what you searched for.`;

async function generateAnnouncementWithGroq(prompt) {
  if (!process.env.GROQ_API_KEY) {
    throw new Error('GROQ_API_KEY is not set in environment variables.');
  }

  async function callGroq(model) {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: prompt }
        ],
        temperature: 0.7,
        max_tokens: 1500
      })
    });

    if (!response.ok) {
      throw new Error(`Groq API failed with status ${response.status} (model: ${model})`);
    }

    const data = await response.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
  }

  let content;
  try {
    content = await callGroq(RESEARCH_MODEL);
  } catch (err) {
    console.error(`Announcement research model (${RESEARCH_MODEL}) failed, falling back to ${FALLBACK_MODEL}:`, err.message);
    content = await callGroq(FALLBACK_MODEL);
  }

  return content || 'Failed to generate announcement content.';
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('announcement')
    .setDescription('Draft a professional server announcement using AI.')
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Provide a prompt for the AI to draft an announcement.')
        .addStringOption(opt =>
          opt.setName('prompt').setDescription('What should this announcement be about?').setRequired(true).setMaxLength(1000)
        )
    ),

  async execute(interaction) {
    if (!interaction.member.roles.cache.has(MANAGER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MANAGER_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const prompt = interaction.options.getString('prompt');

    const generatedContent = await generateAnnouncementWithGroq(prompt).catch(err => {
      console.error('Groq Error:', err);
      return null;
    });

    if (!generatedContent) {
      return interaction.editReply({
        content: '<a:xmark:1482372774684000306> Could not reach Groq API to draft your announcement. Try again shortly.',
      });
    }

    const draftId = Date.now().toString(36);
    announcementDrafts.set(draftId, {
      content: generatedContent,
      authorId: interaction.user.id,
      channelId: null,
      pingType: 'none'
    });

    const channelSelect = new ActionRowBuilder().addComponents(
      new ChannelSelectMenuBuilder()
        .setCustomId(`ann_channel_${draftId}`)
        .setPlaceholder('Select target announcement channel...')
        .addChannelTypes(ChannelType.GuildText)
    );

    const pingSelect = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`ann_ping_${draftId}`)
        .setPlaceholder('Select mention / ping type...')
        .addOptions([
          { label: 'No Ping', value: 'none', description: 'Publish without any mentions.', emoji: '<a:xmark:1482372774684000306>' },
          { label: '@everyone Ping', value: 'everyone', description: 'Ping everyone in the server.', emoji: '<:announcement:1509563789992005652>' },
          { label: '@here Ping', value: 'here', description: 'Ping active members online.', emoji: '<:cmgt:1516048706707914903>' }
        ])
    );

    const actionRow = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`ann_publish_${draftId}`)
        .setLabel('Publish Announcement')
        .setStyle(ButtonStyle.Success)
        .setEmoji('<a:checkmark:1482036290022015014>'), 
      new ButtonBuilder()
        .setCustomId(`ann_cancel_${draftId}`)
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('<a:xmark:1482372774684000306>')
    );

    const headerContainer = buildStatusContainer(0x2B2D31, '<:staff:1535976101682090005> AI Announcement Review', 'Review your draft below, select the target channel and ping type, then click **Publish**.');
    
    const reviewContainer = buildAnnouncementContainer(generatedContent, 'none');
    reviewContainer.addActionRowComponents(channelSelect);
    reviewContainer.addActionRowComponents(pingSelect);
    reviewContainer.addActionRowComponents(actionRow);

    return interaction.editReply({
      components: [headerContainer, reviewContainer],
      flags: MessageFlags.IsComponentsV2
    });
  },

  async handleAnnouncementComponent(interaction) {
    if (!interaction.member.roles.cache.has(MANAGER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MANAGER_ROLE_ID);
    }

    const customId = interaction.customId;
    const parts = customId.split('_');
    const action = parts[1];
    const draftId = parts[2];

    const draft = announcementDrafts.get(draftId);
    if (!draft) {
      return interaction.reply({
        content: '<a:xmark:1482372774684000306> This announcement session has expired or was already handled.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (interaction.user.id !== draft.authorId) {
      return interaction.reply({
        content: '<a:xmark:1482372774684000306> You are not authorized to control this announcement draft.',
        flags: MessageFlags.Ephemeral
      });
    }

    if (action === 'channel') {
      await interaction.deferUpdate();
      draft.channelId = interaction.values[0];
      return;
    }

    if (action === 'ping') {
      await interaction.deferUpdate();
      draft.pingType = interaction.values[0];
      return;
    }

    if (action === 'cancel') {
      announcementDrafts.delete(draftId);
      const cancelContainer = buildStatusContainer(0xED4245, 'Draft Cancelled', '<a:xmark:1482372774684000306> Announcement draft cancelled.');
      return interaction.update({
        components: [cancelContainer],
        flags: MessageFlags.IsComponentsV2
      });
    }

    if (action === 'publish') {
      if (!draft.channelId) {
        return interaction.reply({
          content: '<:hazard:1516053028258451456> Please select a target announcement channel from the dropdown menu first!',
          flags: MessageFlags.Ephemeral
        });
      }

      await interaction.deferUpdate();

      const targetChannel = await interaction.guild.channels.fetch(draft.channelId).catch(() => null);
      if (!targetChannel) {
        return interaction.followUp({
          content: '<a:xmark:1482372774684000306> The selected channel could not be found.',
          flags: MessageFlags.Ephemeral
        });
      }

      // Public Announcement send (Components V2 Compliant)
      await targetChannel.send({
        allowedMentions: { parse: ['everyone'] },
        components: [buildAnnouncementContainer(draft.content, draft.pingType)],
        flags: MessageFlags.IsComponentsV2
      }).catch(err => {
        console.error('Failed to send public announcement:', err);
      });

      announcementDrafts.delete(draftId);

      const successContainer = buildStatusContainer(0x57F287, 'Announcement Published', `<a:checkmark:1482036290022015014> Announcement successfully published to <#${draft.channelId}>!`);
      return interaction.editReply({
        components: [successContainer],
        flags: MessageFlags.IsComponentsV2
      });
    }
  }
};