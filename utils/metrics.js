const MetricsConfig = require('../models/MetricsConfig');

async function updateMetrics(client) {
  try {
    const configs = await MetricsConfig.find({});
    for (const config of configs) {
      const guild = client.guilds.cache.get(config.guildId);
      if (!guild) continue;

      const totalCount = guild.memberCount;
      const botCount = guild.members.cache.filter(m => m.user.bot).size;
      const humanCount = totalCount - botCount;
      const boostCount = guild.premiumSubscriptionCount || 0;

      const channelsToUpdate = [
        { id: config.totalVC, name: `Total: ${totalCount.toLocaleString()}` },
        { id: config.humanVC, name: `Humans: ${humanCount.toLocaleString()}` },
        { id: config.botVC, name: `Bots: ${botCount.toLocaleString()}` },
        { id: config.boostVC, name: `Boosts: ${boostCount}` }
      ];

      for (const ch of channelsToUpdate) {
        if (!ch.id) continue;
        const channel = await guild.channels.fetch(ch.id).catch(() => null);
        if (channel && channel.name !== ch.name) {
          await channel.setName(ch.name).catch(() => null);
        }
      }
    }
  } catch (err) {
    console.error('[Metrics] Update loop fault:', err);
  }
}

function startMetricsLoop(client) {
  // Run once immediately, then every 10 minutes
  updateMetrics(client);
  setInterval(() => updateMetrics(client), 10 * 60 * 1000);
}

module.exports = { startMetricsLoop };