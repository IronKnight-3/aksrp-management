const { ActionRowBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js');
const { Partnership, denyMissingRole } = require('../../shared');
const { TEAM_TAGS, hasPromoteAccess } = require('../../../utils/ranks');

const BUTTON_PREFIX = 'partnership_terminate_';

function guildScope(guildId) {
  return {
    $or: [
      { guildId },
      ...(process.env.GUILD_ID === guildId ? [{ guildId: { $exists: false } }] : [])
    ]
  };
}

module.exports = [
  {
    match: interaction => interaction.isButton() && interaction.customId.startsWith(BUTTON_PREFIX),
    async handle(interaction) {
      try {
      const owner = interaction.user.id === interaction.guild.ownerId;
      if (!hasPromoteAccess(interaction.member, owner)) {
        return denyMissingRole(interaction, TEAM_TAGS.management, 'or any higher staff rank');
      }

      const partnershipId = interaction.customId.slice(BUTTON_PREFIX.length);
      const record = await Partnership.findOne({ partnershipId, ...guildScope(interaction.guild.id) });
      if (!record) return interaction.reply({ content: 'This partnership is no longer active.', ephemeral: true });
      if (!record.logMessageId || record.logMessageId !== interaction.message.id || record.logChannelId !== interaction.channelId) {
        return interaction.reply({ content: 'Use the termination button in the partnership logs entry.', ephemeral: true });
      }

      const reasonModal = new ModalBuilder()
        .setCustomId(`partnership_terminate_reason_${record.partnershipId}_${interaction.user.id}_${interaction.message.id}`)
        .setTitle('Terminate Partnership');
      const reasonInput = new TextInputBuilder()
        .setCustomId('termination_reason')
        .setLabel('Reason for termination')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMinLength(3)
        .setMaxLength(500)
        .setPlaceholder('Explain why this partnership is being terminated.');
      reasonModal.addComponents(new ActionRowBuilder().addComponents(reasonInput));
      return interaction.showModal(reasonModal);
      } catch (error) {
        console.error('[Partnership] Termination button failed:', error);
        return interaction.reply({ content: `Could not open the termination form: ${error.message}`, ephemeral: true }).catch(() => null);
      }
    }
  }
];
