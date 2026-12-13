const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const BotControl = require('../models/BotControl');
const { buildVersionLabel, resolveBotCommit } = require('../utils/botControl');

const DEVELOPER_ID = '1173697225914859642';

// Live build version — stamped into BotControl on every boot by
// core/ready.js via buildVersionLabel (single source of truth, rolls
// 1.9 -> 2.0). Never hardcode a version here again.
async function liveBotVersion(guildId) {
  const bc = guildId ? await BotControl.findOne({ guildId }).select('botVersion botBuildSeq').lean().catch(() => null) : null;
  if (bc?.botVersion && bc.botVersion !== 'unknown') return bc.botVersion;
  return buildVersionLabel(bc?.botBuildSeq || 0, resolveBotCommit());
}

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
    const botVersion = await liveBotVersion(interaction.guildId);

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
          `> **Version:** \`${botVersion}\`\n` +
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