// Button handlers: ban requests.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, MessageFlags, ModCase, ModalBuilder, TextInputBuilder, TextInputStyle, denyMissingRole, requireConfiguredRole } = require('../../shared');


module.exports = [
  // New ComponentsV2 Ban Request Approve Button -> opens a reason modal
  {
    match: (interaction) => interaction.customId.startsWith('ban_req_approve_'),
    async handle(interaction) {
      if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

      const parts = interaction.customId.split('_');
      const caseId = parts[3];
      const targetId = parts[4];

      const approveReasonModal = new ModalBuilder()
        .setCustomId(`ban_req_approve_modal_${caseId}_${targetId}_${interaction.message.id}`)
        .setTitle('Finalize Ban Reason');

      const approveReasonInput = new TextInputBuilder()
        .setCustomId('approve_reason_input')
        .setLabel('Reason for Ban')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('Enter the official reason this ban is being enforced...')
        .setRequired(true);

      approveReasonModal.addComponents(new ActionRowBuilder().addComponents(approveReasonInput));
      return await interaction.showModal(approveReasonModal);
      return CONTINUE;
    }
  },
  // New ComponentsV2 Ban Request Deny Button -> opens a reason modal
  {
    match: (interaction) => interaction.customId.startsWith('ban_req_deny_'),
    async handle(interaction) {
      if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

      const parts = interaction.customId.split('_');
      const caseId = parts[3];
      const targetId = parts[4];

      const denyRequestModal = new ModalBuilder()
        .setCustomId(`ban_req_deny_modal_${caseId}_${targetId}_${interaction.message.id}`)
        .setTitle('Deny Ban Request');

      const denyRequestInput = new TextInputBuilder()
        .setCustomId('deny_request_reason_input')
        .setLabel('Reason for Denial')
        .setStyle(TextInputStyle.Paragraph)
        .setPlaceholder('Enter the official reason this ban request is being denied...')
        .setRequired(true);

      denyRequestModal.addComponents(new ActionRowBuilder().addComponents(denyRequestInput));
      return await interaction.showModal(denyRequestModal);
      return CONTINUE;
    }
  },
  // Ban Request "Detailed Info" button -> opens an ephemeral paginated panel
  {
    match: (interaction) => interaction.customId.startsWith('ban_detail_open_'),
    async handle(interaction) {
      const requiredRoleId = '1459609014865236030';
      if (!interaction.member?.roles.cache.has(requiredRoleId) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, requiredRoleId);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      try {
        const parts = interaction.customId.split('_'); // ban, detail, open, caseId, targetId
        const targetId = parts[4];
        const { buildDetailContainer } = require('../../../commands/ban-request');
        const container = await buildDetailContainer(interaction.guild, targetId, 0);
        return await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
      } catch (err) {
        console.error('ban_detail_open fault:', err);
        return await interaction.editReply({ content: `Failed to load detailed info: \`${err.message}\`` }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Ban Request detail panel pagination (Previous/Next)
  {
    match: (interaction) => interaction.customId.startsWith('ban_detail_page_') && interaction.customId !== 'ban_detail_page_indicator',
    async handle(interaction) {
      try {
        const parts = interaction.customId.split('_'); // ban, detail, page, targetId, page
        const targetId = parts[3];
        const page = parseInt(parts[4], 10) || 0;
        const { buildDetailContainer } = require('../../../commands/ban-request');
        const container = await buildDetailContainer(interaction.guild, targetId, page);
        return await interaction.update({ components: [container], flags: MessageFlags.IsComponentsV2 });
      } catch (err) {
        console.error('ban_detail_page fault:', err);
        return await interaction.reply({
          content: `Failed to change page: \`${err.message}\``,
          flags: MessageFlags.Ephemeral
        }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Old Legacy Fallback Ban Request Buttons
  {
    match: (interaction) => interaction.customId.startsWith('deny_'),
    async handle(interaction) {
      const caseId = interaction.customId.split('_')[1];
      const modCase = await ModCase.findOne({ caseId });
      if (!modCase) return interaction.reply({ content: 'Case data not found in the database.', ephemeral: true });
      modCase.active = false;
      await modCase.save();
      return interaction.reply({ content: `Ban request ${caseId} has been denied and deactivated.`, ephemeral: true });
      return CONTINUE;
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('approve_'),
    async handle(interaction) {
      const caseId = interaction.customId.split('_')[1];
      const modCase = await ModCase.findOne({ caseId });
      if (!modCase) return interaction.reply({ content: 'Case data not found in the database.', ephemeral: true });
      modCase.active = false;
      await modCase.save();
      const targetUser = await interaction.guild.members.fetch(modCase.userId).catch(() => null);
      if (!targetUser) return interaction.reply({ content: 'Target user not found in the server.', ephemeral: true });
      await targetUser.ban({ reason: modCase.reason }).catch(() => null);
      return interaction.reply({ content: `Ban request ${caseId} approved. User has been banned.`, ephemeral: true });
      return CONTINUE;
    }
  },
];