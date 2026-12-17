const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const BotControl = require('../models/BotControl');
const WebDeveloper = require('../models/WebDeveloper');
const { buildVersionLabel, resolveBotCommit } = require('../utils/botControl');

const OWNER_ID = '1173697225914859642';

// Live build version - stamped into BotControl on every boot by
// core/ready.js via buildVersionLabel (single source of truth,
// three-part 1.1.x where x = boot counter; a full wipe resets it so
// the next restart starts again at 1.1.1). Never hardcode a version here again.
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

// Resolve a display username WITHOUT ever producing a mention - /about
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
      ? await WebDeveloper.find({ guildId: interaction.guildId }).select('discordId rankId').lean().catch(() => [])
      : [];
    // Show the real rank name (Web Control → developer ranks) instead of a
    // generic "Web Developers" label. Developers without a rank have full
    // access, so they are labelled as such.
    // Rank names live in the shared DeveloperRank collection (owned by the
    // dashboard API) - the bot has no model file for it, so read it the same
    // way utils/developerAccess.js does.
    const mongoose = require('mongoose');
    const DeveloperRank = mongoose.models.DeveloperRank || mongoose.model('DeveloperRank', new mongoose.Schema({}, { strict: false }));
    const rankRows = devRows?.length
      ? await DeveloperRank.find({ guildId: interaction.guildId }).select('name').lean().catch(() => [])
      : [];
    const rankName = new Map((rankRows || []).map((r) => [String(r._id), r.name]));
    const devByRank = new Map();
    for (const row of devRows || []) {
      const id = String(row.discordId || '');
      if (!id || id === OWNER_ID) continue;
      const label = row.rankId ? (rankName.get(String(row.rankId)) || 'Deleted rank') : 'Full access';
      if (!devByRank.has(label)) devByRank.set(label, []);
      devByRank.get(label).push(await plainName(client, id).catch(() => id));
    }
    // Highest ranks first: full access, then named ranks alphabetically.
    const devRankLines = [...devByRank.entries()]
      .sort(([a], [b]) => (a === 'Full access' ? -1 : b === 'Full access' ? 1 : a.localeCompare(b)))
      .map(([label, names]) => `> **${label}:** ${names.join(', ')}`);

    const infoLines = [
      `> **Version:** ${botVersion}`,
      `> **Owner:** ${ownerName}`,
      ...(devRankLines.length ? devRankLines : ['> **Web Developers:** none granted yet']),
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
      `- Staff Management\n- Sessions & Quota\n- ER:LC Moderation\n- Discord Moderation\n- Applications\n- Tickets & Appeals\n- Staff Trainings & Handbooks\n- CAD - LEO / FD / DOT / Civilian\n- Giveaways\n- Automations & Audits`;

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
          `-# Requested <t:${nowUnix}:R>`
        )
      );

    return interaction.reply({
      components: [container],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] }
    });
  }
};
