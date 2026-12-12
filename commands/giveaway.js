const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags,
  ContainerBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder,
  TextDisplayBuilder, SlashCommandBuilder
} = require("discord.js");
const mongoose = require('mongoose');
const Giveaway = require('../models/Giveaway');
const { denyMissingRole } = require('../utils/permissions');

// ── Banner URLs — swap these to change top/bottom banners globally ──────────
// NOTE: Discord signed attachment URLs expire (the hardcoded ones below
// started 404ing, which breaks the banner images). To fix permanently,
// re-upload the banners anywhere Discord can fetch them and set env
// GIVEAWAY_BANNER_TOP_URL / GIVEAWAY_BANNER_BOTTOM_URL on the bot host.
// The website create path already attaches the banner files durably.
const BANNER_TOP    = process.env.GIVEAWAY_BANNER_TOP_URL || 'https://cdn.discordapp.com/attachments/1459609025254527205/1576643757359763599/Arkansas_Banner.png?ex=6b0dab6c&is=6b0c59ec&hm=042997752f098a84f032013aca4835888cf5641fd878e00e0ab9ef4fed97bc51';
const BANNER_BOTTOM = process.env.GIVEAWAY_BANNER_BOTTOM_URL || 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';

/** Builds a live giveaway container from raw data — used by both create and the join handler */
function buildGiveawayContainer({ prize, hostMention, pingContent, entries, winners, unixEnd, giveawayId }) {
  return new ContainerBuilder()
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(BANNER_TOP)
      )
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# <:cheers:1515840421727834214> Giveaway\n` +
        `-# CC: ${pingContent || 'None Specified'}\n\n` +
        `**${hostMention}** hosted a new giveaway where you can win <:robux:1515840439452696586> **${prize}**, to join click the button below and make sure you meet the Requirements!\n\n` +
        `<:cmgt:1516048706707914903> **Entries:** \`${entries}\`\n\n` +
        `<:directive:1516048006699548794> **Host:** ${hostMention}\n\n` +
        `<:clock_var_2:1515840425628270653> **Duration:** <t:${unixEnd}:R> (<t:${unixEnd}:F>)\n\n` +
        `<:confetti:1515840427251597332> **Winners:** \`${winners}\`\n\n` +
        `> You must stay active throughout the giveaway and have **24** hours to claim it via opening a ticket, otherwise it will be rerolled!\n\n` +
        `-# ID: ${giveawayId}`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('giveaway_join').setLabel('Join').setStyle(ButtonStyle.Success).setEmoji({ id: '1516101614229000212', name: '_active' }),
        new ButtonBuilder().setCustomId('giveaway_odds').setLabel('Check Odds').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1515840433547116685', name: 'id_card' })
      )
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(BANNER_BOTTOM)
      )
    );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Giveaway management operations suite.')
    .addSubcommand(subcommand =>
      subcommand.setName('create')
        .setDescription('Create a giveaway entry.')
        .addStringOption(opt => opt.setName('prize').setDescription('Prize naming title string').setRequired(true))
        .addIntegerOption(opt => opt.setName('winners').setDescription('Amount of drawn winners').setRequired(true))
        .addStringOption(opt => opt.setName('duration').setDescription('Duration length (e.g. 10m, 2h, 1d)').setRequired(true))
        .addStringOption(opt =>
          opt.setName('ping')
            .setDescription('Select notification distribution scope')
            .setRequired(false)
            .addChoices(
              { name: '@everyone', value: 'everyone' },
              { name: '@here', value: 'here' },
              { name: 'Role Ping (Staff/Members Sync)', value: 'role' }
            )))
    .addSubcommand(subcommand =>
      subcommand.setName('reroll')
        .setDescription('Force-reroll winners on an existing giveaway (active or concluded).')
        .addStringOption(opt => opt.setName('message-id').setDescription('Target message reference identifier').setRequired(true))),

  // Export builder so index.js join handler can reuse it without duplicating markup
  buildGiveawayContainer,

  async execute(interaction) {
    const OWNER_ID = '1173697225914859642';
    const GIVEAWAY_MANAGER_ROLE = '1482023429719724225';

    if (!interaction.member.roles.cache.has(GIVEAWAY_MANAGER_ROLE) && interaction.user.id !== OWNER_ID && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, GIVEAWAY_MANAGER_ROLE);
    }

    if (mongoose.connection.readyState !== 1) {
      return interaction.reply({ content: 'Database processing clusters are offline.', flags: MessageFlags.Ephemeral });
    }

    const sub = interaction.options.getSubcommand();

    // ── /giveaway create ──────────────────────────
    if (sub === 'create') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const prize      = interaction.options.getString('prize');
      const winners    = interaction.options.getInteger('winners');
      const durationStr = interaction.options.getString('duration');
      const pingChoice  = interaction.options.getString('ping');

      const match = durationStr.match(/^(\d+)([mhd])$/);
      if (!match) return interaction.editReply({ content: 'Formatting parse syntax issue (Use 10m, 2h, or 1d format style).' });

      const amount = parseInt(match[1]);
      const unit   = match[2];
      let timeMS   = 0;
      if (unit === 'm') timeMS = amount * 60000;
      if (unit === 'h') timeMS = amount * 3600000;
      if (unit === 'd') timeMS = amount * 86400000;

      const endTime    = new Date(Date.now() + timeMS);
      const unixEnd    = Math.floor(endTime.getTime() / 1000);
      const giveawayId  = `GWAY-${Date.now().toString(36).toUpperCase()}`;

      let pingContent = '';
      if (pingChoice === 'everyone') pingContent = '@everyone';
      if (pingChoice === 'here')    pingContent = '@here';
      if (pingChoice === 'role')    pingContent = `<@&${GIVEAWAY_MANAGER_ROLE}>`;

      if (pingContent) {
        // Send the ping so it actually notifies people, then delete it right
        // away — the CC line inside the giveaway panel itself is the
        // persistent record of who was notified, this message is just the
        // notification trigger and shouldn't stick around in chat.
        const pingMsg = await interaction.channel.send({
          content: pingContent,
          allowedMentions: { parse: pingChoice === 'role' ? ['roles'] : ['everyone'] }
        });
        await pingMsg.delete().catch(() => null);
      }

      const container = buildGiveawayContainer({
        prize,
        hostMention: interaction.user.toString(),
        pingContent,
        entries: 0,
        winners,
        unixEnd,
        giveawayId
      });

      const outMsg = await interaction.channel.send({
        components: [container],
        flags: MessageFlags.IsComponentsV2
      });

      await Giveaway.create({
        messageId: outMsg.id,
        channelId: interaction.channel.id,
        guildId:   interaction.guild.id,
        prize,
        winnerCount: winners,
        endTime,
        entries:   [],
        ended:     false,
        hostId:    interaction.user.id,
        pingContent
      });

      return interaction.editReply({ content: 'Giveaway initiated successfully.' });
    }

    // ── /giveaway reroll ──────────────────────────
    // FIX: queries without filtering by ended=false so it works after conclusion too
    if (sub === 'reroll') {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const targetMsgId = interaction.options.getString('message-id');
      const gData = await Giveaway.findOne({ messageId: targetMsgId });

      if (!gData) {
        return interaction.editReply({ content: `No giveaway record found for message ID \`${targetMsgId}\`. Make sure you're using the correct message ID.` });
      }

      if (gData.entries.length === 0) {
        return interaction.editReply({ content: 'No entries in pool — cannot reroll.' });
      }

      const rerolled = [...gData.entries]
        .sort(() => 0.5 - Math.random())
        .slice(0, gData.winnerCount)
        .map(id => `<@${id}>`);

      const channel = await interaction.guild.channels.fetch(gData.channelId).catch(() => null);
      if (channel) {
        await channel.send({
          components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <:confetti:1515840427251597332> Reroll!\nNew winner(s): ${rerolled.join(', ')} — congrats on winning **${gData.prize}**!`))],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      return interaction.editReply({ content: `Rerolled successfully. New winner(s): ${rerolled.join(', ')}` });
    }
  }
};