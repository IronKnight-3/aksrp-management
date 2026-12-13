const { PRESENCE_ROTATION_MS, rotatePresence } = require('./presence');
const { normalizeSlashCommand } = require('../utils/slashCommandOptions');
const { ContainerBuilder, MessageFlags, Routes, SeparatorBuilder, SeparatorSpacingSize, StickyMessage, TextDisplayBuilder, client, fs, path, repostSticky, restClient, syncQuarantineLockdown, tickets } = require('./shared');

client.once('clientReady', async () => {
  console.log(`Automated systems online as: ${client.user.tag}`);

  // Dashboard liveness heartbeat: the web /api/status reads botHeartbeatAt
  // from the shared BotControl doc and shows the bot offline when it's
  // stale (>3 min, i.e. 3 missed beats). Touched now and every 60s.
  const { touchBotHeartbeat, resolveBotCommit, buildVersionLabel } = require('../utils/botControl');
  const hbGuildId = process.env.GUILD_ID;
  if (hbGuildId) {
    const startedAt = new Date();
    (async () => {
      try {
        const BotControlModel = require('../models/BotControl');
        const prev = await BotControlModel.findOne({ guildId: hbGuildId }).select('botVersion botHeartbeatAt botBuildSeq').lean().catch(() => null);
        // Sequential build counter: +1 on every boot, the source of the
        // dashboard version ("1.1", "1.2", ...) since the host panel
        // cannot resolve a git commit at runtime.
        const counterDoc = await BotControlModel.findOneAndUpdate(
          { guildId: hbGuildId }, { $inc: { botBuildSeq: 1 } }, { upsert: true, new: true }
        ).select('botBuildSeq').lean().catch(() => null);
        const seq = counterDoc?.botBuildSeq || 0;
        const commit = resolveBotCommit();
        const versionLabel = buildVersionLabel(seq, commit);
        console.log(`[BotControl] Bot version ${versionLabel} (build ${seq}) — started ${startedAt.toISOString()}.`);
        let prevDeploy = null;
        await touchBotHeartbeat(hbGuildId, { botVersion: versionLabel, botStartedAt: startedAt, botBuildSeq: seq });
        try {
          const BotDeployModel = require('../models/BotDeploy');
          prevDeploy = await BotDeployModel.findOne({ guildId: hbGuildId }).sort({ startedAt: -1 }).select('commit startedAt').lean().catch(() => null);
          await BotDeployModel.create({ guildId: hbGuildId, commit, buildSeq: seq, version: versionLabel, startedAt });
          // Keep the deploy history bounded (newest 200 boots).
          const stale = await BotDeployModel.find({ guildId: hbGuildId }).sort({ startedAt: -1 }).skip(200).select('_id').lean();
          if (stale.length) await BotDeployModel.deleteMany({ _id: { $in: stale.map((d) => d._id) } });
        } catch (e) { console.warn('[ready] BotDeploy write failed:', e.message); }
        // Deploy confirmation DM to the server owner — no need to watch
        // the host console after every push. Fires on the first tracked
        // boot, on a known commit change, or after real downtime
        // (>2 min since the last heartbeat = deploy/restart, not a
        // crash loop's instant reboot). Delayed so panels are up first.
        const downtimeMs = prev?.botHeartbeatAt ? startedAt.getTime() - new Date(prev.botHeartbeatAt).getTime() : Infinity;
        const firstTracked = !prev?.botVersion || prev.botVersion === 'unknown';
        const commitChanged = commit !== 'unknown' && prevDeploy?.commit && prevDeploy.commit !== 'unknown' && prevDeploy.commit !== commit;
        const prevLabelEarly = prev?.botVersion && prev.botVersion !== 'unknown' ? prev.botVersion : null;
        const labelChanged = !!prevLabelEarly && prevLabelEarly !== versionLabel;
        if (firstTracked || commitChanged || downtimeMs > 120000 || (labelChanged && downtimeMs > 45000)) {
          setTimeout(async () => {
            try {
              const guild = await client.guilds.fetch(hbGuildId).catch(() => null);
              const owner = guild ? await client.users.fetch(guild.ownerId).catch(() => null) : null;
              if (owner && guild) {
                const { findMissingSeedBanners } = require('../utils/bannerUrls');
                const missing = await findMissingSeedBanners(guild).catch(() => []);
                const prevLabel = prev?.botVersion && prev.botVersion !== 'unknown' ? prev.botVersion : null;
                const lines = [
                  '# Bot updated',
                  `Version \`${versionLabel}\` is live${prevLabel ? ` (previously \`${prevLabel}\`)` : ''}. Startup complete — heartbeat OK.`,
                ];
                if (commit !== 'unknown') lines.push(`Commit \`${String(commit).slice(0, 7)}\` — previous deploy \`${prevDeploy?.commit && prevDeploy.commit !== 'unknown' ? String(prevDeploy.commit).slice(0, 7) : 'unknown'}\`.`);
                if (missing?.length) lines.push(`**Banner warning:** ${missing.length} seed banner(s) not found in the banner channel (${missing.join(', ')}) — galleries using them may disappear.`);
                const payload = { components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(lines.join('\n')))], flags: MessageFlags.IsComponentsV2 };
                let sent = false;
                for (let attempt = 1; attempt <= 2 && !sent; attempt++) {
                  try { await owner.send(payload); sent = true; }
                  catch (e) {
                    console.warn(`[ready] Bot updated DM attempt ${attempt} failed: ${e.message}`);
                    if (attempt < 2) await new Promise((r) => setTimeout(r, 10000));
                  }
                }
                console.log(sent ? '[ready] Bot updated DM sent to the server owner.' : '[ready] Bot updated DM could not be delivered after 2 attempts.');
              }
            } catch (e) { console.warn('[ready] Bot updated DM failed:', e.message); }
          }, 15000).unref?.();
        }
      } catch {}
    })();
    const hbTimer = setInterval(() => touchBotHeartbeat(hbGuildId), 60000);
    hbTimer.unref?.();
  }

  // Boot-time panel healing: repost the applications panel if it was
  // deleted while the bot was down (the sessions panel already
  // self-heals on its own tick).
  try {
    const { refreshApplicationPanel } = require('../utils/applicationWorkflow');
    const healGuild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (healGuild) await refreshApplicationPanel(healGuild).catch(() => null);
  } catch {}

  try {
    const commandData = [];
    
    client.commands.forEach(command => {
      if (command.data) commandData.push(normalizeSlashCommand(command.data.toJSON()));
    });

    try {
      const sessionManagement = require('../modules-packages/sessionManagement');
      const enabled = sessionManagement.enabled?.({ logger: { warn: console.warn, info: () => {}, error: () => {} } }) ?? true;
      if (enabled) {
        for (const slashCommand of sessionManagement.slashCommands ?? []) {
          if (slashCommand?.definition?.name) commandData.push(normalizeSlashCommand(slashCommand.definition));
        }
      }
    } catch (err) {
      console.warn('Skipping integrated module commands during registration:', err.message);
    }

    const uniqueCommandsMap = new Map();
    for (const cmd of commandData) {
      if (uniqueCommandsMap.has(cmd.name)) {
        console.log(`[Auto-Fix] Prevented crash by deleting extra duplicate command: /${cmd.name}`);
      }
      uniqueCommandsMap.set(cmd.name, cmd); 
    }
    
    const cleanCommandData = Array.from(uniqueCommandsMap.values());

    await restClient.put(
      Routes.applicationGuildCommands(client.user.id, process.env.GUILD_ID), 
      { body: cleanCommandData } 
    );
    console.log('Successfully reloaded application (/) commands for the guild!');
  } catch (error) {
    console.error('Failed to deploy slash commands:', error);
  }

  if (process.env.GUILD_ID) {
    const partnershipGuild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    const partnerCommand = client.commands.get('partner');
    if (partnershipGuild && partnerCommand?.addTerminationButtonsToExistingListings) {
      partnerCommand.addTerminationButtonsToExistingListings(partnershipGuild).catch(err => {
        console.error('[Partnership] Existing-listing migration failed:', err);
      });
    }
  }

  const activityCheckCommand = client.commands.get('activity-check');
  if (activityCheckCommand?.initChecker) {
    activityCheckCommand.initChecker(client);
    console.log('Activity check expiry sweep started.');
  }

  if (process.env.GUILD_ID) {
    tickets.loadActiveTicketChannels(process.env.GUILD_ID).catch(err => console.error('[Tickets] Failed to load active ticket channels on startup:', err));
  }

  StickyMessage.find({}).then(async (stickies) => {
    for (const sticky of stickies) {
      const channel = await client.channels.fetch(sticky.channelId).catch(() => null);
      if (!channel) continue;
      await repostSticky(channel, sticky);
    }
    if (stickies.length) console.log(`[Sticky] Re-posted ${stickies.length} sticky message(s) on startup.`);
  }).catch(err => console.error('[Sticky] Startup re-sync fault:', err));

  if (process.env.GUILD_ID) {
    const guildForLockdown = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (guildForLockdown) {
      syncQuarantineLockdown(guildForLockdown).catch(err => console.error('[quarantineEnforcer] Startup sync fault:', err));
    }
  }

  try {
    await require('./marketplacePanel')(client);
    require('../utils/marketplace').startQueueLoop(client);
    console.log('[Marketplace] Queue loop and DM listener started.');
  } catch (err) {
    console.error('[Marketplace] Initialization fault:', err);
  }

  try {
    require('../utils/metrics').startMetricsLoop(client);
    console.log('[Metrics] Sidebar update loop started.');
  } catch (err) {
    console.error('[Metrics] Initialization fault:', err);
  }

  try {
    require('./autoResponder')(client);
    require('./boosterEvents')(client);
    require('../utils/watchdog').startWatchdog(client);
    require('../utils/robloxGroup').startGroupJoinPoller(client);
    require('../utils/activityTracker')(client); // <-- ADDED
    require('../utils/activityGraph').startWeeklyGraph(client); // <-- ADDED
    console.log('[AutoResponder, Booster Events, Watchdog, Roblox Group & Activity Tracker] Listeners started.');
  } catch (err) {
    console.error('[AutoResponder] Initialization fault:', err);
  }

  rotatePresence(); 
  setInterval(rotatePresence, PRESENCE_ROTATION_MS);

  const RELOAD_STATE_FILE = path.join(__dirname, '..', 'reload-state.json');
  if (fs.existsSync(RELOAD_STATE_FILE)) {
    try {
      const state = JSON.parse(fs.readFileSync(RELOAD_STATE_FILE, 'utf8'));
      const channel = await client.channels.fetch(state.channelId).catch(() => null);
      const message = channel ? await channel.messages.fetch(state.messageId).catch(() => null) : null;

      if (message) {
        const nowUnix = Math.floor(Date.now() / 1000);
        const completeContainer = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`# <a:checkmark:1482036290022015014> System Reload`)
          )
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`-# The application has finished restarting and is back online.`)
          )
          .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `> **Issued By:** <@${state.executorId}>\n` +
              `> **Issued At:** <t:${state.issuedUnix}:T> (<t:${state.issuedUnix}:R>)\n` +
              `> **Back Online At:** <t:${nowUnix}:T> (<t:${nowUnix}:R>)`
            )
          )
          .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(`**Status:** Reload complete — all systems online.`)
          );

        await message.edit({ components: [completeContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
    } catch (err) {
      console.error('Reload completion sweep fault:', err);
    } finally {
      try { fs.unlinkSync(RELOAD_STATE_FILE); } catch (err) { /* already gone, ignore */ }
    }
  }
});