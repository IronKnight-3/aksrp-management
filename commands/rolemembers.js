const {
  SlashCommandBuilder, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MessageFlags
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

const MIN_ROLE = '1482035269480747250';

function buildRosterContainer(targetRole, members, pages, pageIdx, includeButtons = true) {
  const container = new ContainerBuilder()
    ;

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# <:members:1509563971190001764> Members with ${targetRole.name}\n` +
      `-# Role: <@&${targetRole.id}>\n\n` +
      `**Total Members:** \`${members.size}\``
    )
  );

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small)
  );

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `**Roster (Page ${pageIdx + 1}/${pages.length})**\n${pages[pageIdx]}`
    )
  );

  if (includeButtons && pages.length > 1) {
    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('prev_m').setLabel('Back').setStyle(ButtonStyle.Secondary).setDisabled(pageIdx === 0),
        new ButtonBuilder().setCustomId('next_m').setLabel('Forward').setStyle(ButtonStyle.Primary).setDisabled(pageIdx === pages.length - 1)
      )
    );
  }

  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rolemembers')
    .setDescription('Lists all members inside a specific role with pages')
    .addRoleOption(o => o.setName('role').setDescription('Role to look up').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild } = interaction;

    const baseRole = guild.roles.cache.get(MIN_ROLE);
    if (!baseRole) return interaction.editReply({ content: '<a:xmark:1482372774684000306> Required permission role not found.' });
    if (interaction.member.roles.highest.position < baseRole.position && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MIN_ROLE);
    }

    const targetRole = interaction.options.getRole('role');

    try {
      // guild.members.fetch() has no `role` filter option — passing one is
      // silently ignored and just returns every member in the server. Fetch
      // everyone into cache, then filter down to actual role holders.
      await guild.members.fetch();
      const members = guild.members.cache.filter(m => m.roles.cache.has(targetRole.id));
      if (!members.size) return interaction.editReply({ content: '<a:xmark:1482372774684000306> No members found holding that role.' });

      // Real mentions instead of "username (id)" text — renders as an actual
      // pingable reference to each member.
      const roster = members.map(m => `• <@${m.id}>`);

      const pages = [];
      const pageSize = 20;
      for (let i = 0; i < roster.length; i += pageSize) {
        pages.push(roster.slice(i, i + pageSize).join('\n'));
      }

      let currentPage = 0;
      const container = buildRosterContainer(targetRole, members, pages, currentPage);

      const response = await interaction.editReply({
        components: [container.toJSON()],
        flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2]
      });

      if (pages.length > 1) {
        const collector = response.createMessageComponentCollector({ time: 300000 });

        collector.on('collect', async i => {
          if (i.customId === 'prev_m') currentPage--;
          else if (i.customId === 'next_m') currentPage++;

          await i.update({
            components: [buildRosterContainer(targetRole, members, pages, currentPage).toJSON()],
            flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2]
          });
        });

        collector.on('end', () => {
          const finalContainer = buildRosterContainer(targetRole, members, pages, currentPage, false);
          interaction.editReply({
            components: [finalContainer.toJSON()],
            flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2]
          }).catch(() => null);
        });
      }
    } catch (err) {
      console.error(err);
      await interaction.editReply({ content: '<a:xmark:1482372774684000306> Error gathering role list.' });
    }
  }
};