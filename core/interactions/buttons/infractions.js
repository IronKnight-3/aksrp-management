// Button handlers: staff infractions - the "Void infraction" button on log entries.
const { MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const infractions = require('../../../utils/infractions');
const StaffInfraction = require('../../../models/StaffInfraction');

module.exports = [
  {
    match: interaction => interaction.isButton() && interaction.customId.startsWith('infraction_verbal_continue_'),
    async handle(interaction) {
      if (!infractions.hasInfractionAccess(interaction.member)) {
        return interaction.reply({ content: '<a:xmark:1482372774684000306> Only the High Rank team (or higher) can issue staff infractions.', flags: MessageFlags.Ephemeral });
      }
      const key = interaction.customId.slice('infraction_verbal_continue_'.length);
      const pending = infractions.peekPending(key);
      if (!pending || pending.issuerId !== interaction.user.id || pending.type !== 'verbal_warning') {
        return interaction.reply({ content: 'This verbal warning form expired or belongs to someone else. Run `/infract` again.', flags: MessageFlags.Ephemeral });
      }
      const command = require('../../../commands/infract');
      return interaction.showModal(command.buildModal('verbal_warning', key, pending.targetName || 'Staff Member'));
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('infraction_void_'),
    async handle(interaction) {
      if (!infractions.hasInfractionAccess(interaction.member)) {
        return interaction.reply({ content: '<a:xmark:1482372774684000306> Only the High Rank team (or higher) can void infractions.', flags: MessageFlags.Ephemeral });
      }
      const caseNumber = interaction.customId.replace('infraction_void_', '');
      const modal = new ModalBuilder()
        .setCustomId(`infraction_voidmodal_${caseNumber}`)
        .setTitle(`Void Case #${caseNumber}`)
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reason').setLabel('Reason for voiding this infraction')
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500)
        ));
      return interaction.showModal(modal);
    }
  },
  {
    // CHANGED: Now allows lifting ANY active infraction
    match: (interaction) => interaction.customId.startsWith('infraction_lift_'),
    async handle(interaction) {
      if (!infractions.hasInfractionAccess(interaction.member)) {
        return interaction.reply({ content: '<a:xmark:1482372774684000306> Only the High Rank team (or higher) can lift infractions.', flags: MessageFlags.Ephemeral });
      }
      const caseNumber = parseInt(interaction.customId.replace('infraction_lift_', ''), 10);
      const doc = await StaffInfraction.findOne({ guildId: interaction.guild.id, caseNumber });
      if (!doc) {
        return interaction.reply({ content: `<a:xmark:1482372774684000306> Case #${caseNumber} doesn't exist.`, flags: MessageFlags.Ephemeral });
      }
      
      if (doc.status !== 'active') {
        return interaction.reply({ content: `<a:xmark:1482372774684000306> Case #${caseNumber} isn't active (it's ${doc.status}).`, flags: MessageFlags.Ephemeral });
      }

      const modal = new ModalBuilder()
        .setCustomId(`infraction_liftmodal_${caseNumber}`)
        .setTitle(`Lift Case #${caseNumber}`)
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('reason').setLabel('Reason for lifting this infraction')
            .setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500)
        ));
      return interaction.showModal(modal);
    }
  },
];