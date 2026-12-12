const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('userinfo')
    .setDescription('View detailed profile information for a server member.')
    .addUserOption(option => 
      option.setName('target')
        .setDescription('The member to look up')
        .setRequired(false)),
  async execute(interaction) {
    const user = interaction.options.getUser('target') || interaction.user;
    // Acknowledge within Discord's 3s window before the REST fetch below
    // (10062 Unknown interaction otherwise on a slow network).
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);

    const container = new ContainerBuilder()
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(user.displayAvatarURL({ size: 256, extension: 'png' }))
        )
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:members:1509563971190001764> ${user.tag}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **User ID:** \`${user.id}\`\n` +
          `> **Account Created:** <t:${Math.floor(user.createdTimestamp / 1000)}:F> (<t:${Math.floor(user.createdTimestamp / 1000)}:R>)`
        )
      );

    if (member) {
      const roles = member.roles.cache
        .filter(r => r.id !== interaction.guild.id)
        .sort((a, b) => b.position - a.position)
        .map(r => r.toString())
        .join(', ');

      const keyPermissions = [];
      if (member.permissions.has('Administrator')) keyPermissions.push('`Administrator`');
      if (member.permissions.has('ManageGuild')) keyPermissions.push('`Manage Server`');
      if (member.permissions.has('BanMembers')) keyPermissions.push('`Ban Members`');
      if (member.permissions.has('KickMembers')) keyPermissions.push('`Kick Members`');
      if (member.permissions.has('ModerateMembers')) keyPermissions.push('`Moderate Members`');

      container
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `> **Joined Server:** <t:${Math.floor(member.joinedTimestamp / 1000)}:F> (<t:${Math.floor(member.joinedTimestamp / 1000)}:R>)\n` +
            `> **Highest Role:** ${member.roles.highest.toString()}`
          )
        )
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**Key Permissions**\n${keyPermissions.length > 0 ? keyPermissions.join(', ') : '*No elevated permissions.*'}`
          )
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `**Roles (${member.roles.cache.size - 1})**\n${roles.length > 0 ? roles : '*No roles assigned.*'}`
          )
        );
    } else {
      container
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`<:hazard:1516053028258451456> *This user is not currently a member of this server.*`)
        );
    }

    return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
  }
};