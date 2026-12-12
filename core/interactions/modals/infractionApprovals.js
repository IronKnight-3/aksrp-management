const { MessageFlags } = require('discord.js');
const InfractionApproval = require('../../../models/InfractionApproval');
const { editApprovalMessage } = require('../../../utils/infractionApprovals');
const { hasPromoteAccess } = require('../../../utils/ranks');

module.exports = [
  {
    match: interaction => interaction.customId.startsWith('infraction_approval_deny_modal_'),
    async handle(interaction) {
      if (!hasPromoteAccess(interaction.member, interaction.user.id === interaction.guild.ownerId)) {
        return interaction.reply({ content: 'Only the Management Team or higher can review termination requests.', flags: MessageFlags.Ephemeral });
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const requestId = interaction.customId.slice('infraction_approval_deny_modal_'.length);
      const reason = interaction.fields.getTextInputValue('reason').trim();
      if (!reason) return interaction.editReply('A denial reason is required.');

      const request = await InfractionApproval.findOneAndUpdate(
        { _id: requestId, guildId: interaction.guild.id, status: 'pending' },
        { $set: { status: 'denied', reviewerId: interaction.user.id, reviewReason: reason } },
        { new: true }
      );
      if (!request) return interaction.editReply('This request has already been reviewed or is currently being processed.');

      await editApprovalMessage(interaction.guild, request, 'Denied — no termination was issued.');
      return interaction.editReply('Termination request denied. No infraction was issued.');
    }
  }
];
