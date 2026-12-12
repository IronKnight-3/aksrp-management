const {
  SlashCommandBuilder, MessageFlags, ModalBuilder,
  TextInputBuilder, TextInputStyle, ActionRowBuilder,
  ContainerBuilder, TextDisplayBuilder,
  MediaGalleryBuilder, MediaGalleryItemBuilder
} = require('discord.js');
const StickyMessage = require('../models/StickyMessage');
const { denyMissingRole } = require('../utils/permissions');
const ALLOWED_STICKY_ROLE = '1482023429719724225';

// Accepts '#3498DB', '3498DB', or a bare integer string. Falls back to Discord blurple.
function parseColor(input) {
  if (!input) return 0x3498DB;
  const cleaned = input.toString().trim().replace(/^#/, '');
  const parsed = parseInt(cleaned, 16);
  return Number.isNaN(parsed) ? 0x3498DB : parsed;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('sticky')
    .setDescription('Manage sticky messages for this channel.')
    .addSubcommand(subcmd =>
      subcmd.setName('set')
        .setDescription('Configure a custom sticky message for this channel.'))
    .addSubcommand(subcmd =>
      subcmd.setName('clear')
        .setDescription('Remove the sticky message from this channel.')),

  async execute(interaction) {
    if (!interaction.member.roles.cache.has(ALLOWED_STICKY_ROLE) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, ALLOWED_STICKY_ROLE);
    }

    const subcommand = interaction.options.getSubcommand();

    if (subcommand === 'set') {
      // Pre-fill the modal with existing values if a sticky is already configured
      // for this channel, so editing doesn't mean starting from scratch.
      const existing = await StickyMessage.findOne({ channelId: interaction.channel.id });

      const modal = new ModalBuilder()
        .setCustomId('sticky_config_modal')
        .setTitle('Configure Sticky Message');

      const titleInput = new TextInputBuilder()
        .setCustomId('sticky_title')
        .setLabel('Title')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder('e.g. Server Rules Reminder');
      if (existing?.title) titleInput.setValue(existing.title);

      const descriptionInput = new TextInputBuilder()
        .setCustomId('sticky_description')
        .setLabel('Description')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setPlaceholder('The main sticky text shown in the channel...');
      if (existing?.description) descriptionInput.setValue(existing.description);

      const upperBannerInput = new TextInputBuilder()
        .setCustomId('sticky_upper_banner')
        .setLabel('Upper Banner (Image URL)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder('https://... (shown above the text)');
      if (existing?.upperBannerUrl) upperBannerInput.setValue(existing.upperBannerUrl);

      const lowerBannerInput = new TextInputBuilder()
        .setCustomId('sticky_lower_banner')
        .setLabel('Lower Banner (Image URL)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder('https://... (shown below the text)');
      if (existing?.lowerBannerUrl) lowerBannerInput.setValue(existing.lowerBannerUrl);

      const colorInput = new TextInputBuilder()
        .setCustomId('sticky_color')
        .setLabel('Accent Color (Hex)')
        .setStyle(TextInputStyle.Short)
        .setRequired(false)
        .setPlaceholder('#3498DB');
      if (existing?.color) colorInput.setValue(existing.color.toString(16).toUpperCase());

      modal.addComponents(
        new ActionRowBuilder().addComponents(titleInput),
        new ActionRowBuilder().addComponents(descriptionInput),
        new ActionRowBuilder().addComponents(upperBannerInput),
        new ActionRowBuilder().addComponents(lowerBannerInput),
        new ActionRowBuilder().addComponents(colorInput)
      );

      return interaction.showModal(modal);
    }

    if (subcommand === 'clear') {
      const sticky = await StickyMessage.findOneAndDelete({ channelId: interaction.channel.id });
      if (sticky && sticky.lastMessageId) {
        await interaction.channel.messages.delete(sticky.lastMessageId).catch(() => null);
      }
      return interaction.reply({ content: 'Sticky message cleared from this channel.', flags: MessageFlags.Ephemeral });
    }
  },

  parseColor,

  // Shared builder so index.js's messageCreate re-post logic and the modal
  // submit handler both build the sticky container identically. Components V2
  // has no single "banner" field the way embeds do, so this uses two separate
  // MediaGallery blocks — one placed before the text, one placed after — to
  // give an upper and lower banner around the sticky text.
  buildStickyContainer(sticky) {
    // sticky.color is already a final decimal color value (parseColor() was
    // applied once, at write time, to the raw hex string from the modal) —
    // do NOT run it through parseColor() again here, or decimal digits get
    // misread as hex and produce an out-of-range accent color.
    const container = new ContainerBuilder()
      ;

    if (sticky.upperBannerUrl) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(sticky.upperBannerUrl)
        )
      );
    }

    const bodyText =
      (sticky.title ? `# ${sticky.title}\n` : `# Sticky Message\n`) +
      `\n${sticky.description}`;

    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(bodyText)
    );

    if (sticky.lowerBannerUrl) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(sticky.lowerBannerUrl)
        )
      );
    }

    return container;
  }
};