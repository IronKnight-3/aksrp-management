const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');

const BOT_VERSION = '2.0';
const DEVELOPER_ID = '1173697225914859642';

function formatUptime(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts = [];
  if (days) parts.push(`${days}d`);
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('about')
    .setDescription('View information about this bot.'),

  async execute(interaction) {
    const { client } = interaction;
    const uptimeStr = formatUptime(client.uptime);
    const wsPing = Math.round(client.ws.ping);
    const guildCount = client.guilds.cache.size;
    const nowUnix = Math.floor(Date.now() / 1000);

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <:cmgt:1516048706707914903> ${client.user.username}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Moderation, administration and utility toolkit for this server.`)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Version:** \`${BOT_VERSION}\`\n` +
          `> **Developer:** <@${DEVELOPER_ID}>\n` +
          `> **Uptime:** \`${uptimeStr}\`\n` +
          `> **Latency:** \`${wsPing}ms\`\n` +
          `> **Servers:** \`${guildCount}\`\n` +
          `> **Node.js:** \`${process.version}\`\n` +
          `> **discord.js:** \`v${require('discord.js').version}\``
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Requested <t:${nowUnix}:R>`)
      );

    return interaction.reply({
      components: [container],
      flags: MessageFlags.IsComponentsV2
    });
  }
};