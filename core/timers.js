const { AutoBackupLog, ContainerBuilder, Giveaway, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags, Routes, ShiftReminderLog, ShiftWeekLog, TextDisplayBuilder, autoPromotion, client, erlcPunishments, fs, loa, mongoose, path, pruneOldBackups, restClient, shifts, staffRequest, syncQuarantineLockdown, tickets, writeSnapshot } = require('./shared');
const { runModerationRetention } = require('../utils/moderationRetention');
const shiftQuotaEnforcement = require('../utils/shiftQuotaEnforcement');
const { processErlcCommandQueue } = require('../utils/erlcCommandQueue');
const ShiftAutoInfractionConfig = require('../models/ShiftAutoInfractionConfig');

// Dashboard-editable quota config (Administration → Quotas): weekly hours,
// trainer trainings/week and per-user exemptions. Loaded at each sweep +
// reminder, and every 5 minutes onto utils/shifts.js's exports so the
// /shift panels show the same numbers the enforcement uses.
async function loadQuotaConfig(guildId) {
  const fallback = { weeklyQuotaMs: shifts.WEEKLY_QUOTA_MS, trainerWeeklyQuota: shifts.TRAINER_WEEKLY_TRAINING_QUOTA, exemptUserIds: new Set() };
  try {
    const cfg = await ShiftAutoInfractionConfig.findOne({ guildId }).lean();
    if (!cfg) return fallback;
    const weeklyQuotaMs = cfg.weeklyQuotaMs > 0 ? cfg.weeklyQuotaMs : fallback.weeklyQuotaMs;
    const trainerWeeklyQuota = (cfg.trainerWeeklyQuota === undefined || cfg.trainerWeeklyQuota === null) ? fallback.trainerWeeklyQuota : cfg.trainerWeeklyQuota;
    shifts.WEEKLY_QUOTA_MS = weeklyQuotaMs;
    shifts.TRAINER_WEEKLY_TRAINING_QUOTA = trainerWeeklyQuota;
    return { weeklyQuotaMs, trainerWeeklyQuota, exemptUserIds: new Set(cfg.exemptUserIds || []) };
  } catch { return fallback; }
}
setInterval(async () => {
  try { if (mongoose.connection.readyState === 1) await loadQuotaConfig(process.env.GUILD_ID); } catch { /* sweep reloads anyway */ }
}, 5 * 60 * 1000);

// Dashboard ER:LC command relay: the web API queues commands in Mongo and
// the bot executes them from its allowlisted IP (the API host's IP is
// rejected by ER:LC). See utils/erlcCommandQueue.js.
setInterval(() => { processErlcCommandQueue().catch(() => null); }, 2000);

// Dashboard automation rules (Administration → Automations): evaluated
// every minute; each triggering event fires a rule exactly once.
setInterval(() => { try { require('../utils/automation').evaluateAutomations(process.env.GUILD_ID).catch(() => null); } catch {} }, 60000);

// Web changelog → Discord relay: newly published changelog entries
// (Administration → Changelog on the dashboard) post to the Discord
// changelog channel as ComponentsV2 containers, exactly once.
try {
  const { relayChangelogEntries } = require('../utils/changelogRelay');
  const runChangelogRelay = () => relayChangelogEntries(client).catch((err) => console.error('[ChangelogRelay]', err.message));
  setTimeout(runChangelogRelay, 10000);
  setInterval(runChangelogRelay, 30000);
} catch {}
// Handbook change posts: API writes HandbookChangePost rows on edits;
// the bot relays them to the staff changelog channel.
try {
  const { relayHandbookPosts } = require('../utils/handbookRelay');
  const runHandbookRelay = () => relayHandbookPosts(client).catch((err) => console.error('[HandbookRelay]', err.message));
  setTimeout(runHandbookRelay, 15000);
  setInterval(runHandbookRelay, 30000);
} catch {}
// Appeal screenshot vision: pending appeals with image evidence get an
// AI vision note (supports vs undermines the appeal) saved on the doc;
// undermining screenshots also get a follow-up in the appeal log channel.
try {
  const { scanPendingAppealVision } = require('../utils/appealVision');
  const runAppealVision = () => scanPendingAppealVision(client).catch((err) => console.error('[AppealVision]', err.message));
  setTimeout(runAppealVision, 20000);
  setInterval(runAppealVision, 30000);
} catch {}
// Teleport/exploit detection: per-minute position samples - blatant
// jumps after standing still alert the watchdog channel for review.
try {
  const { pollTeleportWatch } = require('../utils/teleportWatch');
  const runTeleportWatch = () => pollTeleportWatch(client).catch((err) => console.error('[TeleportWatch]', err.message));
  setTimeout(runTeleportWatch, 45000);
  setInterval(runTeleportWatch, 60000);
} catch {}
// Dashboard API health watch: if the API stops answering for 3 checks in
// a row, post once to the watchdog channel, and again on recovery. The
// API watches this bot's heartbeat the same way, so either side going
// down gets noticed without an external monitoring service.
try {
  const apiBase = (process.env.API_BASE_URL || process.env.NEXT_PUBLIC_API_URL || 'https://asrp-dashboard-api.onrender.com').replace(/\/+$/, '');
  let apiFailStreak = 0;
  let apiDownAlerted = false;
  const postApiHealthAlert = async (text) => {
    try {
      const guild = client.guilds.cache.first();
      if (!guild) return;
      const { resolveWatchdogChannel } = require('../utils/watchdog');
      const res2 = await resolveWatchdogChannel(client, guild).catch(() => null);
      const target = res2?.channel;
      if (target) await target.send({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
    } catch {}
  };
  const runApiHealth = async () => {
    let ok = false;
    try {
      const r = await fetch(`${apiBase}/api/status`, { signal: AbortSignal.timeout(15000) });
      ok = r.ok;
    } catch {}
    if (ok) {
      if (apiDownAlerted) { apiDownAlerted = false; await postApiHealthAlert('Dashboard API is responding again.'); }
      apiFailStreak = 0;
      return;
    }
    apiFailStreak++;
    if (apiFailStreak >= 3 && !apiDownAlerted) {
      apiDownAlerted = true;
      await postApiHealthAlert(`<:hazard:1516053028258451456> **Dashboard API unreachable**\n${apiBase}/api/status failed ${apiFailStreak} checks in a row. Dashboard logins, CAD and web actions will fail until the API is back (check Render).`);
    }
  };
  setTimeout(runApiHealth, 90000);
  setInterval(runApiHealth, 120000);
} catch {}
// Recertification reminders: daily sweep DMing members whose training
// recert (last pass + configured days) is due within 14 days/overdue.
try {
  const { runRecertReminders } = require('../utils/recertReminders');
  const runRecert = () => runRecertReminders(client).catch((err) => console.error('[Recert]', err.message));
  setTimeout(runRecert, 60000);
  setInterval(runRecert, 24 * 3600000);
} catch {}
// Idle on-duty detection: flags staff clocked in + in-game who have
// not moved for 10+ minutes to management in the watchdog channel.
try {
  const { startIdleDuty } = require('../utils/idleDuty');
  startIdleDuty(client);
} catch {}
const { retryUnpostedAutomaticTerminationRequests } = require('../utils/infractionApprovals');

// Re-assert the quarantine role's channel denies periodically in case
// someone changes an overwrite without a gateway event reaching the bot.
let quarantineSweepRunning = false;
setInterval(async () => {
  if (quarantineSweepRunning || mongoose.connection.readyState !== 1) return;
  quarantineSweepRunning = true;
  try {
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (guild) await syncQuarantineLockdown(guild);
  } catch (error) {
    console.error('[quarantineEnforcer] Periodic sync fault:', error);
  } finally {
    quarantineSweepRunning = false;
  }
}, 15 * 60 * 1000);

// Aged moderation records trigger one server-wide reset. The durable daily
// run record prevents repeated execution across restarts.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (guild) await runModerationRetention(guild);
  } catch (error) {
    console.error('[Moderation Retention] Sweep fault:', error);
  }
}, 60 * 60 * 1000);

// ── Member count updater ────────────────────────────────────────────────────
setInterval(async () => {
  try {
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;

    // The GuildMembers intent keeps this cache in sync automatically for a
    // guild this size, so we can read counts straight from it instead of
    // making a full paginated API fetch every 10 minutes. Only fall back to
    // an actual fetch if the cache looks incomplete (e.g. right after a
    // restart, before the gateway has finished populating it).
    let members = guild.members.cache;
    if (members.size < guild.memberCount) {
      members = await guild.members.fetch().catch(() => guild.members.cache);
    }
    const totalCount = guild.memberCount;
    const botCount   = members.filter(m => m.user.bot).size;
    const humanCount = totalCount - botCount;
    const boostCount = guild.premiumSubscriptionCount || 0;

    const TOTAL_CHANNEL_ID  = '1520087480995414280';
    const HUMANS_CHANNEL_ID = '1520087483080245401';
    const BOTS_CHANNEL_ID   = '1520087485017751792';
    const BOOSTS_CHANNEL_ID = '1520087486284431360';

    const totalChan = await guild.channels.fetch(TOTAL_CHANNEL_ID).catch(() => null);
    if (totalChan) await totalChan.setName(`Total: ${totalCount}`).catch(() => null);

    const humansChan = await guild.channels.fetch(HUMANS_CHANNEL_ID).catch(() => null);
    if (humansChan) await humansChan.setName(`Humans: ${humanCount}`).catch(() => null);

    const botsChan = await guild.channels.fetch(BOTS_CHANNEL_ID).catch(() => null);
    if (botsChan) await botsChan.setName(`Bots: ${botCount}`).catch(() => null);

    const boostsChan = await guild.channels.fetch(BOOSTS_CHANNEL_ID).catch(() => null);
    if (boostsChan) await boostsChan.setName(`Boosts: ${boostCount}`).catch(() => null);
  } catch (e) {
    console.error('Server statistics channel auto-updater fault:', e);
  }
}, 600000);

// ── Giveaway expiry sweep ───────────────────────────────────────────────────
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;

    const expiredGiveaways = await Giveaway.find({ endTime: { $lte: new Date() }, ended: false });

    for (const giveaway of expiredGiveaways) {
      const channel = await client.channels.fetch(giveaway.channelId).catch(() => null);
      if (!channel) {
        await Giveaway.updateOne({ _id: giveaway._id }, { ended: true });
        continue;
      }

      const entries = giveaway.entries;
      let chosenWinners = [];

      if (entries.length > 0) {
        chosenWinners = [...entries]
          .sort(() => 0.5 - Math.random())
          .slice(0, giveaway.winnerCount)
          .map(id => `<@${id}>`);
      }

      const closedContainer = new ContainerBuilder()
        .addMediaGalleryComponents(
          new MediaGalleryBuilder().addItems(
            new MediaGalleryItemBuilder().setURL('https://i.postimg.cc/gkB0LRs6/image.png')
          )
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# <:cheers:1515840421727834214> Giveaway Concluded\n` +
            `**<:robux:1515840439452696586> Prize:** **${giveaway.prize}**\n\n` +
            `**<:confetti:1515840427251597332> Winners:** ${chosenWinners.length > 0 ? chosenWinners.join(', ') : 'No entries registered.'}\n` +
            `**<:cmgt:1516048706707914903> Total Entries:** \`${entries.length}\`\n\n` +
            `**<:clock_var_2:1515840425628270653> Status:** Concluded / Closed`
          )
        )
        .addMediaGalleryComponents(
          new MediaGalleryBuilder().addItems(
            new MediaGalleryItemBuilder().setURL('https://i.postimg.cc/rmcy29y6/image.png')
          )
        );

      await restClient.patch(
        Routes.channelMessage(giveaway.channelId, giveaway.messageId),
        { body: { flags: 32768, components: [closedContainer.toJSON()] } }
      ).catch(() => null);

      if (chosenWinners.length > 0) {
        await channel.send({
          components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <:confetti:1515840427251597332> Giveaway ended!\nCongratulations ${chosenWinners.join(', ')}! You won **${giveaway.prize}**!`))],
          flags: MessageFlags.IsComponentsV2,
        });
      }

      await Giveaway.updateOne({ _id: giveaway._id }, { ended: true });
    }
  } catch (e) { 
    console.error('Sweep ticker tracking fault:', e); 
  }
}, 15000);

// ── ERLC punishment tracking poll ───────────────────────────────────────────
// Iterates every guild the bot is in (not a single hardcoded GUILD_ID) -
// pollErlcActivity() no-ops gracefully per-guild if that guild hasn't
// configured an ER:LC API key yet.
setInterval(async () => {
  try {
    for (const guild of client.guilds.cache.values()) {
      await erlcPunishments.pollErlcActivity(client, guild).catch(err => {
        console.error(`[ERLC Poll] fault for ${guild.name}:`, err);
      });

      // Uses whatever player list is currently cached - on a failed poll this
      // stays as the last known-good list, which is exactly the safe behavior
      // here (never auto-end a shift because the API had a hiccup).
      await shifts.checkForOfflineShiftEnds(guild, erlcPunishments.getCachedOnlinePlayers(guild.id)).catch(err => {
        console.error('Shift offline-check fault:', err);
      });
    }
  } catch (e) {
    console.error('ERLC punishment poll fault:', e);
  }
}, 15000);

// ── Automatic staff request poll ────────────────────────────────────────────
// Every minute, checks each guild's pending (unclaimed) mod-call count and
// tracks how long it's stayed at/above the threshold - see
// utils/staffRequest.js's checkAutoStaffRequest for the actual 5-minute
// sustained / 15-minute cooldown rules. Skips guilds without an ER:LC API
// key configured (checkAutoStaffRequest no-ops on err.notConfigured).
setInterval(async () => {
  try {
    for (const guild of client.guilds.cache.values()) {
      await staffRequest.checkAutoStaffRequest(guild).catch(err => {
        console.error(`[Staff Request] poll fault for ${guild.name}:`, err);
      });
    }
  } catch (e) {
    console.error('Automatic staff request poll fault:', e);
  }
}, (staffRequest && staffRequest.POLL_INTERVAL_MS) || 60000);

// Keep the application panel message in sync with Bot Control's
// Applications settings (Administration → Bot Control): when the master
// switch or a per-team toggle changes, re-render the panel with those
// buttons greyed out / labelled Closed. Hash-guarded so we only edit
// Discord when something actually changed.
const applicationPanelHashes = new Map();
async function syncApplicationPanels() {
  try {
    const { getBotControl } = require('../utils/botControl');
    const applications = require('../utils/applicationWorkflow');
    for (const guild of client.guilds.cache.values()) {
      try {
        const control = await getBotControl(guild.id);
        const hash = JSON.stringify(control.applications || {});
        if (applicationPanelHashes.get(guild.id) === hash) continue;
        applicationPanelHashes.set(guild.id, hash);
        await applications.refreshApplicationPanel(guild).catch(() => null);
      } catch { /* next tick retries */ }
    }
  } catch { /* polls again next tick */ }
}
setTimeout(syncApplicationPanels, 10000);
setInterval(syncApplicationPanels, 60000);

// Keep the ticket panel in sync with Bot Control ticket-type disables:
// disabled types show as "(Disabled)" on the panel select + a note in the
// embed (the bot edits the panel message). Hash-guarded like applications.
const ticketPanelHashes = new Map();
async function syncTicketPanels() {
  try {
    const { getBotControl } = require('../utils/botControl');
    const { refreshTicketPanel } = require('../utils/tickets');
    for (const guild of client.guilds.cache.values()) {
      try {
        const control = await getBotControl(guild.id);
        const hash = JSON.stringify({
          disabledTicketTypes: control.disabledTicketTypes || [],
          ticketsDisabled: (control.disabledSystems || []).includes('tickets'),
        });
        if (ticketPanelHashes.get(guild.id) === hash) continue;
        ticketPanelHashes.set(guild.id, hash);
        await refreshTicketPanel(guild).catch(() => null);
      } catch { /* next tick retries */ }
    }
  } catch { /* polls again next tick */ }
}
setTimeout(syncTicketPanels, 15000);
setInterval(syncTicketPanels, 60000);



// ── Weekly shift quota summary ──────────────────────────────────────────────
// Runs every 10 minutes; only actually does anything once a week has fully
// rolled over (Monday 00:00 UTC) and that week hasn't already been posted
// (tracked via ShiftWeekLog so a restart never double-posts). Backfills up
// to 4 missed weeks if the bot was offline across a rollover, then stops -
// older gaps are assumed intentional/stale rather than worth surfacing now.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;

    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;

    // Mondays (UTC) only: without this gate, any restart-catchup tick
    // on any weekday immediately posted summaries for unlogged weeks,
    // which looked random/duplicated (e.g. Sunday + Monday posts).
    if (new Date().getUTCDay() !== 1) return;

    await retryUnpostedAutomaticTerminationRequests(guild).catch(err => {
      console.error('[Shift Quota] Could not retry pending termination approval requests:', err);
    });

    const quotaCfg = await loadQuotaConfig(guild.id);

    const shiftRole = guild.roles.cache.get(shifts.SHIFT_ELIGIBLE_ROLE_ID);
    const trainerRole = guild.roles.cache.get(shifts.TRAINER_ROLE_ID);
    if (!shiftRole && !trainerRole) return;

    let weekStart = shifts.getWeekStart(new Date());
    const targetWeekKey = shifts.getWeekKey(new Date(weekStart.getTime() - 7 * 24 * 60 * 60 * 1000));
    let backfillsLeft = 4;

    // Collected in encounter order (newest-uncounted-week first, per the
    // backfill walk below) then processed oldest-first afterwards - see
    // the automatic-promotion pass after this loop for why the order flip
    // matters there.
    const weeksProcessed = [];

    while (backfillsLeft-- > 0) {
      const prevWeekStart = new Date(weekStart);
      prevWeekStart.setUTCDate(prevWeekStart.getUTCDate() - 7);
      const prevWeekEnd = weekStart;
      const weekKey = shifts.getWeekKey(prevWeekStart);

      // Claim the week BEFORE posting (unique index on guildId+weekKey):
      // a restart or second instance ticking at the same moment hits
      // duplicate-key and skips, instead of double-posting the summary
      // and re-sending every personal digest DM.
      let claimedLog = null;
      try { claimedLog = await ShiftWeekLog.create({ guildId: guild.id, weekKey }); }
      catch (e) { if (e.code === 11000) break; throw e; } // caught up - nothing older is missing either

      await guild.members.fetch();
      const eligibleMembers = new Map();
      for (const member of guild.members.cache.values()) {
        if (member.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID) || member.roles.cache.has(shifts.TRAINER_ROLE_ID)) {
          eligibleMembers.set(member.id, member);
        }
      }
      const metLines = [];
      const missedLines = [];
      const exemptLines = [];
      const memberResults = []; // feeds the automatic-promotion pass below

      for (const member of eligibleMembers.values()) {
        const isTrainer = member.roles.cache.has(shifts.TRAINER_ROLE_ID);
        const onLOA = await loa.hasApprovedLOAOverlappingWeek(guild.id, member.id, prevWeekStart, prevWeekEnd);
        if (onLOA) {
          exemptLines.push(`${loa.LOA_EMOJI} <@${member.id}> - on approved LOA; exempt from all weekly quotas and automatic infractions`);
          memberResults.push({ member, onLOA: true, isTrainer, requiredMs: quotaCfg.weeklyQuotaMs, requiredTrainings: quotaCfg.trainerWeeklyQuota });
          continue;
        }
        if (quotaCfg.exemptUserIds.has(member.id)) {
          exemptLines.push(`<:shield1:1515840442023805089> <@${member.id}> - exempt from automatic quota infractions (set by Ownership in the dashboard)`);
          memberResults.push({ member, onLOA: true, isTrainer, exempt: true, requiredMs: quotaCfg.weeklyQuotaMs, requiredTrainings: quotaCfg.trainerWeeklyQuota });
          continue;
        }
        const totalMs = await shifts.getWeeklyTotalMs(guild.id, member.id, prevWeekStart, prevWeekEnd);
        const trainingCount = isTrainer
          ? await shifts.getWeeklyTrainingCount(guild.id, member.id, prevWeekStart, prevWeekEnd)
          : 0;
        const metShiftQuota = totalMs >= quotaCfg.weeklyQuotaMs;
        const metTrainingQuota = !isTrainer || trainingCount >= quotaCfg.trainerWeeklyQuota;
        const metQuota = metShiftQuota && metTrainingQuota;
        const line = `<@${member.id}> - shift **${shifts.formatDuration(totalMs)}/${shifts.formatDuration(quotaCfg.weeklyQuotaMs)}**` +
          (isTrainer ? ` · training **${trainingCount}/${quotaCfg.trainerWeeklyQuota}**` : '');
        if (metQuota) metLines.push(`<a:checkmark:1482036290022015014> ${line}`);
        else missedLines.push(`<a:xmark:1482372774684000306> ${line}`);
        memberResults.push({ member, onLOA: false, totalMs, isTrainer, trainingCount, metShiftQuota, metTrainingQuota, metQuota, requiredMs: quotaCfg.weeklyQuotaMs, requiredTrainings: quotaCfg.trainerWeeklyQuota });
      }

      await shiftQuotaEnforcement.processWeek(guild, weekKey, memberResults).catch(err => {
        console.error(`[Shift Quota] Automatic infraction pass fault for week ${weekKey}:`, err);
      });

      const channel = await guild.channels.fetch(shifts.SHIFT_LOG_CHANNEL_ID).catch(err => {
        console.error('Failed to fetch shift log channel for weekly summary:', err);
        return null;
      });

      if (channel) {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `### <:shield1:1515840442023805089> Weekly Shift Quota Summary\n` +
            `-# Week of <t:${Math.floor(prevWeekStart.getTime() / 1000)}:D> · Shift quota: ${shifts.formatDuration(quotaCfg.weeklyQuotaMs)}/week · Trainer quota: ${quotaCfg.trainerWeeklyQuota} completed training/week\n\n` +
            `**Met Quota**\n${metLines.length ? metLines.join('\n') : '*None*'}\n\n` +
            `**Missed Quota**\n${missedLines.length ? missedLines.join('\n') : '*None*'}` +
            (exemptLines.length ? `\n\n**Exempt (LOA)**\n${exemptLines.join('\n')}` : '')
          ));

        await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } })
          .catch(async (err) => {
            console.error('Failed to post weekly shift quota summary:', err);
            // Release the claim so the next Monday tick retries the post.
            if (claimedLog) await ShiftWeekLog.deleteOne({ _id: claimedLog._id }).catch(() => null);
          });
      }

      // Personal weekly quota digest DM - current week only (backfilled
      // weeks are stale news), skipped for LOA / dashboard-exempt staff.
      if (weekKey === targetWeekKey) {
        for (const r of memberResults) {
          if (r.onLOA || r.exempt) continue;
          const lines = [];
          lines.push(r.metShiftQuota
            ? `<a:checkmark:1482036290022015014> Shift time: **${shifts.formatDuration(r.totalMs || 0)}/${shifts.formatDuration(r.requiredMs)}** - quota met`
            : `<a:xmark:1482372774684000306> Shift time: **${shifts.formatDuration(r.totalMs || 0)}/${shifts.formatDuration(r.requiredMs)}** - quota missed`);
          if (r.isTrainer) lines.push(r.metTrainingQuota
            ? `<a:checkmark:1482036290022015014> Trainings hosted: **${r.trainingCount}/${r.requiredTrainings}** - quota met`
            : `<a:xmark:1482372774684000306> Trainings hosted: **${r.trainingCount}/${r.requiredTrainings}** - quota missed`);
          const digestContainer = new ContainerBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(
              r.metQuota
                ? `### <:shield1:1515840442023805089> Weekly Quota - Complete\nWeek of <t:${Math.floor(prevWeekStart.getTime() / 1000)}:D>\n\n${lines.join('\n')}\n\nQuota met for this week - nice work. A fresh week starts today.`
                : `### <:shield1:1515840442023805089> Weekly Quota - Missed\nWeek of <t:${Math.floor(prevWeekStart.getTime() / 1000)}:D>\n\n${lines.join('\n')}\n\nAn automatic quota infraction has been recorded against you for the week above (see your cases with \`/infractions\`). A fresh week starts today.`
            ));
          await r.member.send({ components: [digestContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        }
      }

      // ShiftWeekLog claim was recorded before posting (loop head).

      weeksProcessed.push({ weekKey, memberResults });
      weekStart = prevWeekStart; // step back another week to check for older gaps
    }

    // ── Automatic quota-based promotions ─────────────────────────────────
    // Must run oldest-week-first for consecutive-week streaks (the 2-week
    // rule for Internal Affairs/Management/Ownership ranks) to be counted
    // correctly - the backfill walk above collects newest-first, so reverse
    // before handing off. See utils/autoPromotion.js for the actual rules.
    for (const { weekKey, memberResults } of weeksProcessed.reverse()) {
      const promotionResults = memberResults.filter(result => result.member.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID));
      await autoPromotion.processWeek(guild, weekKey, promotionResults, client.user).catch(err => {
        console.error(`Automatic promotion pass fault for week ${weekKey}:`, err);
      });
    }
  } catch (e) {
    console.error('Weekly shift quota summary fault:', e);
  }
}, 600000);

// ── Automatic weekly backup ─────────────────────────────────────────────────
// Checks every 30 minutes; once it's Monday past 03:00 UTC and this week
// hasn't been backed up yet (tracked via AutoBackupLog so a restart or
// multiple ticks never double-write), it takes one structural snapshot and
// deletes the previous auto-backup - only ever one on disk at a time, to
// keep storage use flat instead of growing forever.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;

    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;

    const now = new Date();
    if (now.getUTCDay() !== 1 || now.getUTCHours() < 3) return; // Monday, past a quiet hour

    const weekKey = shifts.getWeekKey(shifts.getWeekStart(now));
    const alreadyDone = await AutoBackupLog.findOne({ guildId: guild.id, dateKey: weekKey });
    if (alreadyDone?.filename && fs.existsSync(path.join(__dirname, '..', 'backups', alreadyDone.filename))) return;

    const filename = await writeSnapshot(guild, 'Automatic Weekly Backup', 'auto-backup');
    pruneOldBackups('auto-backup');
    if (alreadyDone) {
      alreadyDone.filename = filename;
      await alreadyDone.save();
    } else {
      await AutoBackupLog.create({ guildId: guild.id, dateKey: weekKey, filename }).catch(err => {
        console.error(`Failed to record AutoBackupLog for week ${weekKey} - may re-run later today:`, err);
      });
    }

    console.log(`[Auto Backup] Weekly snapshot saved: ${filename}`);
  } catch (e) {
    console.error('Automatic backup sweep fault:', e);
  }
}, 1800000);

// ── Weekly shift quota reminder ─────────────────────────────────────────────
// Checks every 30 minutes; once it's Friday past 12:00 UTC and this week's
// reminder batch hasn't gone out yet, DMs everyone with the shift-eligible
// role who's still under quota (and not on an approved LOA) a heads-up with
// how much time they have left before Monday's reset.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;

    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;

    const now = new Date();
    if (now.getUTCDay() !== 5 || now.getUTCHours() < 12) return; // Friday, past midday UTC

    const weekStart = shifts.getWeekStart(now);
    const weekKey = shifts.getWeekKey(weekStart);
    const alreadySent = await ShiftReminderLog.findOne({ guildId: guild.id, weekKey });
    if (alreadySent) return;

    const weekEnd = shifts.getWeekEnd(weekStart);
    const quotaCfg = await loadQuotaConfig(guild.id);
    const shiftRole = guild.roles.cache.get(shifts.SHIFT_ELIGIBLE_ROLE_ID);
    const trainerRole = guild.roles.cache.get(shifts.TRAINER_ROLE_ID);
    if (!shiftRole && !trainerRole) return;

    await guild.members.fetch();
    let remindersSent = 0;

    const eligibleMembers = [...guild.members.cache.values()].filter(member =>
      member.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID) || member.roles.cache.has(shifts.TRAINER_ROLE_ID)
    );
    // Dashboard DM preference opt-outs (Personal Settings → Bot DMs):
    // members who turned weekly quota reminder DMs off.
    let dmReminderOptOuts = new Set();
    try {
      const UserPreference = require('../models/UserPreference');
      const optOutRows = await UserPreference.find({ dmShiftReminders: false }).select('discordId').lean();
      dmReminderOptOuts = new Set(optOutRows.map((r) => String(r.discordId)));
    } catch {}
    for (const member of eligibleMembers) {
      const onLOA = await loa.hasApprovedLOAOverlappingWeek(guild.id, member.id, weekStart, weekEnd);
      if (onLOA) continue;
      if (quotaCfg.exemptUserIds.has(member.id)) continue; // dashboard exemption - no reminder either
      if (dmReminderOptOuts.has(member.id)) continue; // dashboard DM preference - reminders off

      const isTrainer = member.roles.cache.has(shifts.TRAINER_ROLE_ID);
      const totalMs = await shifts.getWeeklyTotalMs(guild.id, member.id, weekStart, weekEnd);
      const trainingCount = isTrainer
        ? await shifts.getWeeklyTrainingCount(guild.id, member.id, weekStart, weekEnd)
        : 0;
      const shiftQuotaMet = totalMs >= quotaCfg.weeklyQuotaMs;
      const trainingQuotaMet = !isTrainer || trainingCount >= quotaCfg.trainerWeeklyQuota;
      if (shiftQuotaMet && trainingQuotaMet) continue;

      const remainingMs = Math.max(0, quotaCfg.weeklyQuotaMs - totalMs);
      const missing = [];
      if (!shiftQuotaMet) missing.push(`Shift time: **${shifts.formatDuration(totalMs)}/${shifts.formatDuration(quotaCfg.weeklyQuotaMs)}** (${shifts.formatDuration(remainingMs)} remaining)`);
      if (!trainingQuotaMet) missing.push(`Training hosted: **${trainingCount}/${quotaCfg.trainerWeeklyQuota}** completed training`);
      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `### <:clock_var_2:1515840425628270653> Shift Quota Reminder\n` +
          `The following weekly requirements are still outstanding before the week resets Monday:\n${missing.map(item => `- ${item}`).join('\n')}\n\n` +
          `Use \`/shift manage\` to clock in or host a training if you are a trainer.`
        ));

      await member.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(err => {
        console.error(`Failed to DM shift quota reminder to ${member.id}:`, err.message);
      });
      remindersSent++;
    }

    await ShiftReminderLog.create({ guildId: guild.id, weekKey, sentCount: remindersSent }).catch(err => {
      console.error(`Failed to record ShiftReminderLog for week ${weekKey} - may re-send later today:`, err);
    });

    console.log(`[Shift Reminder] Sent ${remindersSent} quota reminder DM(s) for week ${weekKey}.`);
  } catch (e) {
    console.error('Shift reminder sweep fault:', e);
  }
}, 1800000);

// ── Ticket auto-close (inactivity) ──────────────────────────────────────────
// Checks every 30 minutes for open/claimed tickets with no activity in the
// last 3 days and closes them automatically (transcript + DM offers still
// happen exactly as they would for a manual close - see closeTicket).
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;
    await tickets.sweepInactiveTickets(client, guild);
  } catch (e) {
    console.error('Ticket auto-close sweep fault:', e);
  }
}, 1800000);

// ── Ticket scheduled closes ──────────────────────────────────────────────────
// Runs every 30 seconds (much tighter than the inactivity sweep above)
// since /ticket closerequest delays can be as short as 1 minute - a 30-min
// check interval would make short delays meaningless.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;
    await tickets.sweepScheduledCloses(client, guild);
  } catch (e) {
    console.error('Ticket scheduled-close sweep fault:', e);
  }
}, 30000);

