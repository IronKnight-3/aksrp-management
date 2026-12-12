// Button handlers: staff shifts.
// Moved verbatim out of index.js — each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, shifts } = require('../../shared');


module.exports = [
  // /shift manage panel buttons — ephemeral, only usable by the panel's owner
  {
    match: (interaction) => interaction.customId.startsWith('shift_manage_'),
    async handle(interaction) {
      const parts = interaction.customId.split('_'); // shift, manage, action, ownerId
      const action = parts[2];
      const ownerId = parts[3];

      if (interaction.user.id !== ownerId) {
        return interaction.reply({ content: 'This isn\'t your shift panel.', flags: MessageFlags.Ephemeral });
      }

      await interaction.deferUpdate();

      let result = null;
      if (action === 'start') result = await shifts.startShift(interaction.guild, { discordId: interaction.user.id, source: 'discord' });
      else if (action === 'break') result = await shifts.pauseShift(interaction.guild, interaction.user.id);
      else if (action === 'resume') result = await shifts.resumeShift(interaction.guild, interaction.user.id);
      else if (action === 'end') result = await shifts.endShift(interaction.guild, { discordId: interaction.user.id });

      const panel = await shifts.buildManagePanel(interaction.guild, interaction.user.id);
      await interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });

      if (result && !result.ok) {
        const message = result.error === 'not_eligible'
          ? `You no longer hold the <@&${shifts.SHIFT_ELIGIBLE_ROLE_ID}> role.`
          : result.error;
        await interaction.followUp({ content: `<a:xmark:1482372774684000306> ${message}`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } }).catch(() => null);
      }
      return;
      return CONTINUE;
    }
  },
  // /shift admin panel buttons — persistent (no local timeout), like
  // shift_manage_ above. Add/Remove open a modal; Force End acts immediately.
  {
    match: (interaction) => interaction.customId.startsWith('shift_admin_') && !interaction.customId.startsWith('shift_admin_modal_'),
    async handle(interaction) {
      const parts = interaction.customId.split('_'); // shift, admin, action, targetId, invokerId
      const action = parts[2];
      const targetId = parts[3];
      const invokerId = parts[4];

      if (interaction.user.id !== invokerId) {
        return interaction.reply({ content: 'This isn\'t your panel.', flags: MessageFlags.Ephemeral });
      }
      // Re-check permission on every click rather than only when the panel
      // was opened — this panel has no expiry, so someone's access could
      // have changed since.
      if (!interaction.member.roles.cache.has(shifts.SHIFT_ADMIN_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return interaction.reply({ content: `You no longer hold <@&${shifts.SHIFT_ADMIN_ROLE_ID}>.`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      }

      if (action === 'add' || action === 'remove') {
        const modal = new ModalBuilder()
          .setCustomId(`shift_admin_modal_${action}_${targetId}_${invokerId}`)
          .setTitle(action === 'add' ? 'Add Shift Time' : 'Remove Shift Time')
          .addComponents(
            new ActionRowBuilder().addComponents(
              new TextInputBuilder().setCustomId('minutes').setLabel('Minutes').setStyle(TextInputStyle.Short).setRequired(true)
            ),
            new ActionRowBuilder().addComponents(
              new TextInputBuilder().setCustomId('reason').setLabel('Reason (optional)').setStyle(TextInputStyle.Paragraph).setRequired(false)
            )
          );
        return interaction.showModal(modal);
      }

      if (action === 'forceend') {
        await interaction.deferUpdate();
        const result = await shifts.endShift(interaction.guild, { discordId: targetId, forcedBy: interaction.user.id });
        const panel = await shifts.buildAdminPanel(interaction.guild, targetId, invokerId);
        await interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });
        if (!result.ok) {
          await interaction.followUp({ content: `<a:xmark:1482372774684000306> ${result.error}`, flags: MessageFlags.Ephemeral }).catch(() => null);
        }
        return;
      }
      return;
      return CONTINUE;
    }
  },
];