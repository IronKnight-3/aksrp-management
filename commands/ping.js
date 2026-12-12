const { 
  SlashCommandBuilder, MessageFlags, ContainerBuilder, 
  TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize 
} = require('discord.js');
const mongoose = require('mongoose');
const botState = require('../utils/botState');

function formatBytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check the bot\'s latency, system status, and uptime'),

  async execute(interaction) {
    // 1. Initial measurement timestamp
    const startTime = Date.now();

    // Calculate uptime metrics dynamically
    const totalSeconds = process.uptime();
    const days = Math.floor(totalSeconds / (3600 * 24));
    const hours = Math.floor((totalSeconds % (3600 * 24)) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);

    const uptimeString = `\`${days}d ${hours}h ${minutes}m ${seconds}s\``;
    const wsLatency = `\`${interaction.client.ws.ping}ms\``;

    // 2. Send placeholder response to calculate REST round-trip speed
    const pingContainer = new ContainerBuilder();
    pingContainer.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`<a:loading:1515849182207017020> **Pinging connection nodes...**`)
    );

    const msg = await interaction.reply({
      components: [pingContainer],
      flags: MessageFlags.IsComponentsV2,
      fetchReply: true
    });

    // 3. Final calculations
    const restLatency = `\`${Date.now() - startTime}ms\``;

    // Database connection status
    const dbStateNames = { 0: 'Disconnected', 1: 'Connected', 2: 'Connecting', 3: 'Disconnecting' };
    const dbState = dbStateNames[mongoose.connection.readyState] || 'Unknown';
    const dbHealthy = mongoose.connection.readyState === 1;

    // Memory usage
    const mem = process.memoryUsage();

    // Last anti-nuke trigger
    let antiNukeLine;
    if (botState.lastAntiNukeTrigger) {
      const { type, detail, timestamp } = botState.lastAntiNukeTrigger;
      const unix = Math.floor(timestamp / 1000);
      antiNukeLine = `**${type}** — ${detail} (<t:${unix}:R>)`;
    } else {
      antiNukeLine = 'None recorded since last restart';
    }

    // 4. Update the layout to present complete performance + system metrics
    const resultsContainer = new ContainerBuilder();

    resultsContainer.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`## <a:checkmark:1482036290022015014> Pong!`)
    );

    resultsContainer.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false)
    );

    resultsContainer.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> <:internet:1509564951487057970> **API Gateway Latency:** ${wsLatency}\n` +
        `> <:arrow_right:1515840416107466853> **REST Round-Trip Speed:** ${restLatency}\n` +
        `> <:clock_var_2:1515840425628270653> **System Uptime:** ${uptimeString}`
      )
    );

    resultsContainer.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );

    resultsContainer.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> <:cmgt:1516048706707914903> **Database:** ${dbHealthy ? 'Connected' : dbState}\n` +
        `> <:folder:1509564562322751719> **Memory (RSS):** \`${formatBytes(mem.rss)}\` | **Heap:** \`${formatBytes(mem.heapUsed)}\` / \`${formatBytes(mem.heapTotal)}\`\n` +
        `> <:hazard:1516053028258451456> **Last Anti-Nuke Trigger:** ${antiNukeLine}`
      )
    );

    await interaction.editReply({
      components: [resultsContainer],
      flags: MessageFlags.IsComponentsV2
    });
  }
};