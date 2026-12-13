const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const BotControl = require('../models/BotControl');
const WebDeveloper = require('../models/WebDeveloper');
const { buildVersionLabel, resolveBotCommit } = require('../utils/botControl');

const OWNER_ID = '1173697225914859642';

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

// Resolve a display username WITHOUT ever producing a mention — /about
// can be run in public channels, and mentioning the owner/developers
// there would ping them. Falls back to the raw ID in code ticks.
async function plainName(client, id) {
  const cached = client.users.cache.get(id);
  if (cached?.username) return cached.username;
  const u = await client.users.fetch(id).catch(() => null);
  return u?.username || String(id);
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
    const commandCount = client.commands?.size || null;

    const ownerName = await plainName(client, OWNER_ID).catch(() => OWNER_ID);
    const devRows = interaction.guildId
      ? await WebDeveloper.find({ guildId: interaction.guildId }).select('discordId').lean().catch(() => [])
      : [];
    const devNames = [];
    for (const row of devRows || []) {
      const id = String(row.discordId || '');
      if (!id || id === OWNER_ID) continue;
      devNames.push(await plainName(client, id).catch(() => id));
    }
    const developersLine = devNames.length ? devNames.join(', ') : 'none granted yet';

    const infoLines = [
      `> **Version:** ${botVersion}`,
      `> **Owner:** ${ownerName}`,
      `> **Web Developers:** ${developersLine}`,
      `> **Uptime:** ${uptimeStr}`,
      `> **Latency:** ${wsPing}ms`,
      `> **Servers:** ${guildCount}`,
    ];
    if (commandCount) infoLines.push(`> **Commands:** ${commandCount}`);
    infoLines.push(
      `> **Node.js:** ${process.version}`,
      `> **discord.js:** v${require('discord.js').version}`,
    );

    const featuresText =
      `**What this bot does**
` +
      `AKSRP's all-in-one staff toolkit — moderation (infractions, reports, tickets, appeals), on-duty shifts with quota tracking, staff trainings and handbooks, and an ER:LC watchdog that flags mass-RDM/VDM, suspicious names and bad avatars for staff review. It also powers the multi-department CAD (LEO / FD / DOT / civilian characters with live map, economy and court) shared with the web dashboard — issue something in Discord and it shows on the site, and vice versa.`;

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <:cmgt:1516048706707914903> ${client.user.username}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Moderation, administration and utility toolkit for this server.`)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(infoLines.join('\n'))
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(featuresText)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# The owner and Web Developers are listed by name only — this command never pings anyone.\n-# Requested <t:${nowUnix}:R>`
        )
      );

    return interaction.reply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] }
    });
  }
};
