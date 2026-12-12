const {
  SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder,
  SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder, ButtonStyle
} = require('discord.js');
const { getServerInfo, buildJoinUrl } = require('../utils/erlc');

// Any Permission value other than "Normal" means the player currently
// holds in-game staff power (Server Moderator / Server Administrator /
// Server Owner).
function isStaffPermission(permission) {
  return !!permission && permission !== 'Normal';
}

async function buildInfoContainer(guildId) {
  const info = await getServerInfo(guildId, { Players: true, Queue: true });

  const players = info.Players || [];
  const queueCount = Array.isArray(info.Queue) ? info.Queue.length : 0;

  const staffInGame = players
    .filter(p => isStaffPermission(p.Permission))
    .map(p => {
      const [username] = (p.Player || 'Unknown:0').split(':');
      return `<:staff:1535976101682090005> **${username}** — ${p.Permission}`;
    });

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:internet:1509564951487057970> ${info.Name || 'ER:LC Server'}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# Live private server status`)
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> <:members:1509563971190001764> **Players:** \`${info.CurrentPlayers ?? '?'} / ${info.MaxPlayers ?? '?'}\`\n` +
        `> <:clock_var_2:1515840425628270653> **Queue:** \`${queueCount}\` waiting\n` +
        `> <:id_card:1515840433547116685> **Join Code:** \`${info.JoinKey || 'Unavailable'}\``
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**<:directive:1516048006699548794> Staff In-Game (${staffInGame.length})**\n` +
        (staffInGame.length ? staffInGame.join('\n') : '*No staff currently in-game.*')
      )
    );

  const refreshRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('erlc_info_refresh')
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji({ id: '1515840416107466853', name: 'arrow_right' })
  );

  refreshRow.addComponents(
    new ButtonBuilder()
      .setLabel('Join Server')
      .setStyle(ButtonStyle.Link)
      .setURL(buildJoinUrl())
      .setEmoji({ id: '1515840433547116685', name: 'id_card' })
  );

  container.addActionRowComponents(refreshRow);

  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('erlc-info')
    .setDescription('View live ER:LC private server status.'),

  buildInfoContainer,

  async execute(interaction) {
    await interaction.deferReply();

    try {
      const container = await buildInfoContainer(interaction.guild.id);
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    } catch (err) {
      return interaction.editReply({ content: `<a:xmark:1482372774684000306> Could not fetch server info: \`${err.message}\`` });
    }
  }
};
