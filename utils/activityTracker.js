const DailyStats = require('../models/DailyStats');
const UserDailyActivity = require('../models/UserDailyActivity');
const MessageLog = require('../models/MessageLog');

module.exports = (client) => {
  // 1. Track Messages — guild total (DailyStats), per-user daily count
  // (UserDailyActivity, for the Staff Activity tab) and a light message
  // log (MessageLog, browsed from Administration → Discord).
  client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;
    const today = new Date().toISOString().slice(0, 10);
    await DailyStats.findOneAndUpdate(
      { guildId: message.guild.id, dateString: today },
      { $inc: { messages: 1 } },
      { upsert: true }
    ).catch(() => null);
    await UserDailyActivity.findOneAndUpdate(
      { guildId: message.guild.id, discordId: message.author.id, dateString: today },
      { $inc: { messages: 1 } },
      { upsert: true }
    ).catch(() => null);
    await MessageLog.create({
      guildId: message.guild.id,
      userId: message.author.id,
      username: message.author.username,
      channelId: message.channelId,
      channelName: message.channel?.name || null,
      content: String(message.content || '').slice(0, 2000),
      createdAt: new Date()
    }).catch(() => null);
  });

  // 2. Track New Joins
  client.on('guildMemberAdd', async (member) => {
    if (!member.guild) return;
    const today = new Date().toISOString().slice(0, 10);
    await DailyStats.findOneAndUpdate(
      { guildId: member.guild.id, dateString: today },
      { $inc: { joins: 1 } },
      { upsert: true }
    ).catch(() => null);
  });

  // 3. Track Voice Channel Minutes (Runs every 60 seconds)
  setInterval(async () => {
    const guild = client.guilds.cache.first();
    if (!guild) return;

    // Count how many users are currently in a VC (excluding bots)
    const activeMembers = guild.voiceStates.cache.filter(vs => vs.channelId && vs.member && !vs.member.user.bot);
    const activeVCUsers = activeMembers.size;
    if (activeVCUsers === 0) return;

    const today = new Date().toISOString().slice(0, 10);
    await DailyStats.findOneAndUpdate(
      { guildId: guild.id, dateString: today },
      { $inc: { vcMinutes: activeVCUsers } }, // Adds 1 minute per user in VC
      { upsert: true }
    ).catch(() => null);
    // Per-user voice minutes for the Staff Activity tab.
    await Promise.all(activeMembers.map(vs =>
      UserDailyActivity.findOneAndUpdate(
        { guildId: guild.id, discordId: vs.member.id, dateString: today },
        { $inc: { vcMinutes: 1 } },
        { upsert: true }
      ).catch(() => null)
    ));
  }, 60000);

  console.log('[Activity Tracker] Live tracking started (Messages, Joins, VC Time).');
};