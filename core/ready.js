const { PRESENCE_ROTATION_MS, rotatePresence } = require('./presence');
const { normalizeSlashCommand } = require('../utils/slashCommandOptions');
const { ContainerBuilder, MessageFlags, Routes, SeparatorBuilder, SeparatorSpacingSize, StickyMessage, TextDisplayBuilder, client, fs, path, repostSticky, restClient, syncQuarantineLockdown, tickets } = require('./shared');

client.once('clientReady', async () => {
  console.log(`Automated systems online as: ${client.user.tag}`);

  // Dashboard liveness heartbeat: the web /api/status reads botHeartbeatAt
  // from the shared BotControl doc and shows the bot offline when it's
  // stale (>3 min, i.e. 3 missed beats). Touched now and every 60s.
  const { touchBotHeartbeat } = require('../utils/botControl');
  const hbGuildId = process.env.GUILD_ID;
  if (hbGuildId) {
    let botVersion = 'unknown';
    try { botVersion = require('child_process').execSync('git rev-parse --short=7 HEAD', { cwd: path.join(__dirname, '..'), encoding: 'utf8', timeout: 5000 }).trim() || 'unknown'; } catch {}
    touchBotHeartbeat(hbGuildId, { botVersion, botStartedAt: new Date() });
    const hbTimer = setInterval(() => touchBotHeartbeat(hbGuildId), 60000);
    hbTimer.unref?.();
  }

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