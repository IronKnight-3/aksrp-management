const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const { quarantineMember, removeQuarantine } = require('../utils/quarantine');
const { requireConfiguredRole } = require('../utils/permissions');
const { getGuildConfig } = require('../utils/guildConfig');

function buildContainer({ accentColor, title, body, fields = [], footer }) {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}`));
  container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  if (fields.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(fields.join('\n')));
  }
  if (footer) {
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`-# ${footer}`));
  }
  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('quarantine')
    .setDescription('Manage user quarantine status.')
    .addSubcommand(sub =>
      sub.setName('apply')
        .setDescription('Apply quarantine to a user.')
        .addUserOption(option => option.setName('user').setDescription('User to quarantine').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for quarantine').setRequired(true)))
    .addSubcommand(sub =>
      sub.setName('remove')
        .setDescription('Remove quarantine from a user.')
        .addUserOption(option => option.setName('user').setDescription('User to remove from quarantine').setRequired(true)))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // Per-guild configurable (see /config) — replaces the old hardcoded
    // ALLOWED_ROLES list. Owner bypass is built into requireConfiguredRole.
    if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

    const subcommand = interaction.options.getSubcommand();
    const targetUser = interaction.options.getUser('user');
    const targetMember = await interaction.guild.members.fetch(targetUser.id);
    const nowUnix = Math.floor(Date.now() / 1000);

    if (subcommand === 'apply') {
      const reason = interaction.options.getString('reason');
      const success = await quarantineMember(targetMember, `Quarantined by ${interaction.user.tag}: ${reason}`);

      if (!success) {
        return interaction.editReply({
          components: [buildContainer({
            accentColor: 0xED4245,
            title: '<a:xmark:1482372774684000306> Quarantine Failed',
            body: `Could not apply the quarantine role to ${targetUser}. Check role hierarchy and bot permissions.`,
          })],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      const config = await getGuildConfig(interaction.guild.id);
      const quarantineRoleId = config.settings?.quarantineRoleId;

      return interaction.editReply({
        components: [buildContainer({
          accentColor: 0xE67E22,
          title: '<:hazard:1516053028258451456> Quarantine Applied',
          body: `**User:** ${targetUser}\n**Issued By:** ${interaction.user.toString()}\n**Reason:** ${reason}`,
          fields: [`**Role Assigned:** ${quarantineRoleId ? `<@&${quarantineRoleId}>` : '*(not configured)*'}`],
          footer: `<t:${nowUnix}:F> (<t:${nowUnix}:R>)`,
        })],
        flags: MessageFlags.IsComponentsV2,
      });
    }

    if (subcommand === 'remove') {
      const success = await removeQuarantine(targetMember, `Quarantine removed by ${interaction.user.tag}`);

      if (!success) {
        return interaction.editReply({
          components: [buildContainer({
            accentColor: 0xED4245,
            title: '<a:xmark:1482372774684000306> Remove Failed',
            body: `Could not remove the quarantine role from ${targetUser}. Check role hierarchy and bot permissions.`,
          })],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      return interaction.editReply({
        components: [buildContainer({
          accentColor: 0x57F287,
          title: '<a:checkmark:1482036290022015014> Quarantine Removed',
          body: `**User:** ${targetUser}\n**Issued By:** ${interaction.user.toString()}\n\nThe quarantine role has been removed and their previous roles have been restored.`,
          footer: `<t:${nowUnix}:F> (<t:${nowUnix}:R>)`,
        })],
        flags: MessageFlags.IsComponentsV2,
      });
    }
  },
};