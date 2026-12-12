// Modal handlers: sticky messages.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, StickyMessage } = require('../../shared');


module.exports = [
  // Sticky message config modal (Components V2, upper + lower banner)
  {
    match: (interaction) => interaction.customId === 'sticky_config_modal',
    async handle(interaction) {
      await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

      const { buildStickyContainer, parseColor } = require('../../../commands/sticky');

      const title         = interaction.fields.getTextInputValue('sticky_title') || null;
      const description    = interaction.fields.getTextInputValue('sticky_description');
      const upperBannerUrl = interaction.fields.getTextInputValue('sticky_upper_banner') || null;
      const lowerBannerUrl = interaction.fields.getTextInputValue('sticky_lower_banner') || null;
      const colorInput     = interaction.fields.getTextInputValue('sticky_color') || null;

      for (const [label, url] of [['upper banner', upperBannerUrl], ['lower banner', lowerBannerUrl]]) {
        if (url && !url.startsWith('http://') && !url.startsWith('https://')) {
          return interaction.followUp({ content: `The ${label} URL must start with http:// or https://.`, flags: [MessageFlags.Ephemeral] });
        }
      }

      const sticky = await StickyMessage.findOneAndUpdate(
        { channelId: interaction.channel.id },
        {
          title,
          description,
          upperBannerUrl,
          lowerBannerUrl,
          color: parseColor(colorInput),
          lastMessageId: null
        },
        { upsert: true, new: true }
      );

      const sentMsg = await interaction.channel.send({
        components: [buildStickyContainer(sticky).toJSON()],
        flags: [MessageFlags.IsComponentsV2]
      });

      sticky.lastMessageId = sentMsg.id;
      await sticky.save();

      return interaction.followUp({ content: 'Sticky message successfully configured and posted.', flags: [MessageFlags.Ephemeral] });
      return CONTINUE;
    }
  },
];