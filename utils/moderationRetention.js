const path = require('path');
const fs = require('fs');
const ModCase = require('../models/ModCase');
const AutomodCase = require('../models/AutomodCase');
const ErlcPunishment = require('../models/ErlcPunishment');
const StaffInfraction = require('../models/StaffInfraction');
const InfractionApproval = require('../models/InfractionApproval');
const ModerationRetentionRun = require('../models/ModerationRetentionRun');
const { sendCommand } = require('./erlc');

const RETENTION_MS = 365 * 24 * 60 * 60 * 1000;
const PUBLIC_ANNOUNCEMENT_FALLBACK = '1459609024805732369';
const WARNINGS_FILE = path.join(__dirname, '..', 'warnings.json');
const inProgressGuilds = new Set();

async function findPublicChannel(guild) {
  const system = guild.systemChannel;
  if (system?.isTextBased() && system.permissionsFor(guild.members.me)?.has('SendMessages')) return system;
  const fallback = await guild.channels.fetch(PUBLIC_ANNOUNCEMENT_FALLBACK).catch(() => null);
  return fallback?.isTextBased() && fallback.permissionsFor(guild.members.me)?.has('SendMessages') ? fallback : null;
}

async function runModerationRetention(guild) {
  if (!guild || guild.id !== process.env.GUILD_ID) return { skipped: true };
  if (inProgressGuilds.has(guild.id)) return { skipped: true };
  const cutoff = new Date(Date.now() - RETENTION_MS);
  const [oldDiscord, oldAutomod, oldErlc, oldStaffInfraction] = await Promise.all([
    ModCase.exists({ timestamp: { $lte: cutoff } }),
    AutomodCase.exists({ timestamp: { $lte: cutoff } }),
    ErlcPunishment.exists({ guildId: guild.id, timestamp: { $lte: cutoff } }),
    StaffInfraction.exists({ guildId: guild.id, timestamp: { $lte: cutoff } })
  ]);
  if (!oldDiscord && !oldAutomod && !oldErlc && !oldStaffInfraction) return { skipped: true };

  const dateKey = new Date().toISOString().slice(0, 10);
  inProgressGuilds.add(guild.id);
  let run;
  try {
    run = await ModerationRetentionRun.findOne({ guildId: guild.id, dateKey });
    if (run?.status === 'completed') return { skipped: true };
    if (run?.status === 'running' && run.startedAt > new Date(Date.now() - 15 * 60 * 1000)) return { skipped: true };
    if (run) {
      run.status = 'running'; run.startedAt = new Date(); run.error = null; await run.save();
    } else {
      try {
        run = await ModerationRetentionRun.create({ guildId: guild.id, dateKey, status: 'running' });
      } catch (err) {
        if (err.code === 11000) return { skipped: true };
        throw err;
      }
    }
  } catch (err) {
    throw err;
  } finally {
    inProgressGuilds.delete(guild.id);
  }

  inProgressGuilds.add(guild.id);

  const announcementChannel = await findPublicChannel(guild);
  if (!announcementChannel) {
    run.status = 'failed'; run.error = 'No writable public announcement channel was available.'; await run.save();
    console.error(`[Moderation Retention] ${run.error} Reset was not started.`);
    inProgressGuilds.delete(guild.id);
    return { skipped: true, error: run.error };
  }

  const announcement = await announcementChannel.send({
    content: 'Scheduled moderation data reset: at least one tracked moderation record has reached 365 days. The bot will clear moderation records and attempt to unban all Discord and bot-tracked ER:LC bans for this server. The reset is underway.'
  });

  try {
    const discordBans = await guild.bans.fetch();
    let discordUnbanned = 0;
    for (const ban of discordBans.values()) {
      await guild.members.unban(ban.user.id, 'Scheduled 365-day moderation reset');
      discordUnbanned++;
    }

    const activeErlcBans = await ErlcPunishment.find({ guildId: guild.id, type: 'ban', status: 'active' });
    for (const record of activeErlcBans) {
      if (!record.robloxUsername) continue;
      const response = await sendCommand(guild.id, `:unban ${record.robloxUsername}`);
      if (response?.message && response.message.toLowerCase() !== 'success') {
        throw new Error(`ER:LC did not confirm unban for ${record.robloxUsername}: ${response.message}`);
      }
    }

    const [discordDeleted, automodDeleted, erlcDeleted, staffInfractionsDeleted, approvalsDeleted] = await Promise.all([
      ModCase.deleteMany({}), AutomodCase.deleteMany({}), ErlcPunishment.deleteMany({ guildId: guild.id }),
      StaffInfraction.deleteMany({ guildId: guild.id }), InfractionApproval.deleteMany({ guildId: guild.id })
    ]);
    if (fs.existsSync(WARNINGS_FILE)) fs.writeFileSync(WARNINGS_FILE, '{}\n', 'utf8');

    run.status = 'completed'; run.completedAt = new Date(); run.error = null; await run.save();
    await announcement.edit({ content: `Scheduled moderation reset completed. Discord bans removed: **${discordUnbanned}**. Bot-tracked ER:LC bans processed: **${activeErlcBans.length}**. Discord, ER:LC, and staff infraction records cleared: **${discordDeleted.deletedCount + automodDeleted.deletedCount + erlcDeleted.deletedCount + staffInfractionsDeleted.deletedCount + approvalsDeleted.deletedCount}**.` });
    inProgressGuilds.delete(guild.id);
    return { completed: true };
  } catch (err) {
    run.status = 'failed'; run.error = String(err.message).slice(0, 1000); await run.save();
    await announcement.edit({ content: `Scheduled moderation reset did not finish: \`${String(err.message).slice(0, 300)}\`. Records were retained so the operation can be retried; Discord unbans already completed may have taken effect.` }).catch(() => null);
    console.error('[Moderation Retention] Reset failed:', err);
    inProgressGuilds.delete(guild.id);
    return { error: err.message };
  }
}

module.exports = { runModerationRetention, RETENTION_MS };
