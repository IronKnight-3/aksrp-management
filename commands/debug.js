const { 
  SlashCommandBuilder, 
  MessageFlags, 
  ContainerBuilder, 
  TextDisplayBuilder, 
  SeparatorBuilder, 
  SeparatorSpacingSize 
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { denyMissingRole } = require('../utils/permissions');
const { resolveBotCommit, buildVersionLabel } = require('../utils/botControl');
const { findMissingSeedBanners } = require('../utils/bannerUrls');

function stripCommentsAndStrings(code) {
  let out = '';
  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i], c2 = code[i + 1];
    if (c === '/' && c2 === '/') {
      while (i < n && code[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && c2 === '*') {
      i += 2;
      while (i < n && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      out += ' ';
      i++;
      while (i < n && code[i] !== quote) {
        if (code[i] === '\\') i++;
        i++;
      }
      i++;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function buildStatusContainer(accentColor, title, body) {
  const container = new ContainerBuilder();
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}`));
  container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false));
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(body));
  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('debug')
    .setDescription('Runs live infrastructure diagnostics and static code analysis (Staff Only)'),

  async execute(interaction) {
    const REQUIRED_ROLE_ID = '1482145804440305785';
    
    if (!interaction.member.roles.cache.has(REQUIRED_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, REQUIRED_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const report = {
      warnings: [],
      failed: [],
      loadTimes: []
    };

    // --- 1. LIVE INFRASTRUCTURE DIAGNOSTICS ---
    let dbPing = 'Disconnected';
    let dbStatusIcon = '<:hazard:1516053028258451456>';
    
    try {
      if (mongoose.connection.readyState === 1) {
        const dbStart = Date.now();
        await mongoose.connection.db.admin().ping();
        const dbEnd = Date.now();
        const latency = dbEnd - dbStart;
        dbPing = `${latency}ms`;
        dbStatusIcon = latency > 1500 ? '<:hazard:1516053028258451456>' : '<a:checkmark:1482036290022015014>';
        
        if (latency > 2000) report.warnings.push({ file: 'Database', problems: [`High DB Latency (${latency}ms). This WILL cause interaction timeouts.`]});
      }
    } catch (err) {
      dbPing = 'Error';
      report.failed.push({ file: 'Database', reason: 'Failed to execute database ping.' });
    }

    const wsPing = interaction.client.ws.ping;
    const wsIcon = wsPing > 500 ? '<:hazard:1516053028258451456>' : '<a:checkmark:1482036290022015014>';

    // --- 1b. DEPLOY / RUNTIME STATE ---
    const botCommit = resolveBotCommit();
    const upSec = Math.floor(process.uptime());
    const upText = `${Math.floor(upSec / 3600)}h ${Math.floor((upSec % 3600) / 60)}m`;
    const memText = `${Math.round(process.memoryUsage().rss / 1048576)} MB RSS`;
    let erlcText = 'no key configured';
    try {
      const erlcKey = process.env.ERLC_API_KEY || process.env.ERLC_SERVER_KEY || '';
      if (erlcKey) {
        const timeout = (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(8000) : undefined;
        const r = await fetch('https://api.erlc.gg/v2/server?Players=false&Queue=false', { headers: { 'server-key': erlcKey }, signal: timeout });
        erlcText = r.ok ? 'reachable' : `HTTP ${r.status}`;
      }
    } catch { erlcText = 'unreachable'; }
    let bannerText = 'unknown';
    try {
      const bannerChId = process.env.DISCORD_BANNER_CHANNEL_ID || '1459609025254527205';
      const bch = await interaction.guild.channels.fetch(bannerChId).catch(() => null);
      if (bch?.isTextBased?.()) {
        const bmsgs = await bch.messages.fetch({ limit: 10 }).catch(() => null);
        const withImg = bmsgs ? [...bmsgs.values()].filter(m => m.attachments?.size > 0).length : 0;
        bannerText = `reachable (${withImg}/10 recent uploads)`;
      } else bannerText = 'channel unreachable';
    } catch { bannerText = 'check failed'; }
    try {
      const missingSeeds = await findMissingSeedBanners(interaction.guild).catch(() => []);
      bannerText += missingSeeds.length ? ` · seeds missing: ${missingSeeds.length}` : ' · all seeds found';
    } catch {}
    let heartbeatText = 'unknown';
    let hbAgeS = null;
    let botLabel = null;
    try {
      const bc = await mongoose.connection.db.collection('botcontrols').findOne({ guildId: interaction.guild.id }, { projection: { botHeartbeatAt: 1, botStartedAt: 1, botVersion: 1, botBuildSeq: 1 } }).catch(() => null);
      if (bc?.botHeartbeatAt) {
        hbAgeS = Math.max(0, Math.round((Date.now() - new Date(bc.botHeartbeatAt).getTime()) / 1000));
        heartbeatText = `${hbAgeS}s ago${bc.botStartedAt ? ` · up <t:${Math.floor(new Date(bc.botStartedAt).getTime() / 1000)}:R>` : ''}`;
        botLabel = bc.botVersion && bc.botVersion !== 'unknown' ? bc.botVersion : buildVersionLabel(bc.botBuildSeq, botCommit);
      } else heartbeatText = 'no heartbeat recorded';
    } catch { heartbeatText = 'check failed'; }
    let restartsText = 'unknown';
    try {
      const since = new Date(Date.now() - 86400000);
      const n = await mongoose.connection.db.collection('botdeploys').countDocuments({ guildId: interaction.guild.id, startedAt: { $gte: since } }).catch(() => null);
      if (n !== null) restartsText = `${n} in last 24h`;
    } catch {}
    const ICO = { ok: '<a:checkmark:1482036290022015014>', warn: '<:hazard:1516053028258451456>', bad: '<a:xmark:1482372774684000306>' };
    const erlcIcon = erlcText === 'reachable' ? ICO.ok : (erlcText === 'no key configured' ? ICO.warn : ICO.bad);
    const bannerIcon = !bannerText.startsWith('reachable') ? ICO.bad : (bannerText.includes('seeds missing') || bannerText.startsWith('reachable (0/') ? ICO.warn : ICO.ok);
    const hbIcon = hbAgeS === null ? ICO.bad : (hbAgeS <= 180 ? ICO.ok : (hbAgeS <= 600 ? ICO.warn : ICO.bad));

    // --- 2. COMMAND PARSING & STATIC ANALYSIS ---
    try {
      const commandsPath = path.join(__dirname, '../commands');
      
      if (!fs.existsSync(commandsPath)) {
        report.failed.push({ file: 'System Directory', reason: 'The commands/ source folder could not be located.' });
      } else {
        const getFilesRecursively = (dir) => {
          let results = [];
          const list = fs.readdirSync(dir);
          list.forEach(file => {
            const filePath = path.join(dir, file);
            if (fs.statSync(filePath).isDirectory()) {
              results = results.concat(getFilesRecursively(filePath));
            } else if (file.endsWith('.js')) {
              results.push(filePath);
            }
          });
          return results;
        };

        const extractFunctionBodies = (code) => {
          const bodies = [];
          const funcStartRegex = /(?:async\s+)?function\s*\w*\s*\([^)]*\)\s*\{|(?:async\s+)?(?!(?:if|for|while|switch|catch)\b)\w+\s*\([^)]*\)\s*\{|(?:async\s*)?\([^)]*\)\s*=>\s*\{|(?:async\s*)?(?!(?:if|for|while|switch|catch)\b)\w+\s*=>\s*\{/g;
          let match;
          while ((match = funcStartRegex.exec(code)) !== null) {
            const braceIdx = match.index + match[0].length - 1;
            let depth = 0;
            for (let i = braceIdx; i < code.length; i++) {
              if (code[i] === '{') depth++;
              else if (code[i] === '}') {
                depth--;
                if (depth === 0) { bodies.push(code.slice(braceIdx, i + 1)); break; }
              }
            }
          }
          return bodies;
        };

        const commandFiles = getFilesRecursively(commandsPath);

        for (const filePath of commandFiles) {
          const file = path.basename(filePath);
          try {
            const loadStart = performance.now();
            const command = require(filePath);
            const loadTime = performance.now() - loadStart;

            if (loadTime > 50) {
              report.loadTimes.push(`\`${file}\` (${Math.round(loadTime)}ms)`);
            }

            // Ignore files that are purely prefix commands or helper modules
            const looksLikeIntendedCommand = command.data !== undefined || typeof command.execute === 'function';
            if (!looksLikeIntendedCommand) continue;

            const commandName = command.data?.name || command.name || 'unknown';
            const fileContent = fs.readFileSync(filePath, 'utf8');
            const codeOnly = stripCommentsAndStrings(fileContent);
            const functionBodies = extractFunctionBodies(codeOnly);

            let statusIssues = [];

            const hasModalDeferCollision = functionBodies.some(
              body => body.includes('interaction.showModal(') && body.includes('interaction.deferReply(')
            );
            if (hasModalDeferCollision) {
              statusIssues.push('Contains a modal alongside `deferReply()` on the same interaction.');
            }

            // FIXED: Now accepts `message.` handlers for prefix commands
            const hasOutputHandler = [
              'interaction.reply(', 'interaction.editReply(', 'interaction.followUp(', 'interaction.showModal(',
              'message.reply(', 'message.channel.send(', 'message.edit('
            ].some(pattern => codeOnly.includes(pattern));
            
            if (!hasOutputHandler) {
              statusIssues.push('Missing standard interaction output handlers.');
            }

            if (statusIssues.length > 0) {
              report.warnings.push({ file: `\`${command.data ? '/' : ''}${commandName}\` (${file})`, problems: statusIssues });
            }

          } catch (fileErr) {
            report.failed.push({ file, reason: `Parse Error: ${fileErr.message.substring(0, 50)}` });
          }
        }
      }

      // --- 3. BUILD THE VISUAL DASHBOARD ---
      const accentColor = report.failed.length > 0 ? 0xED4245 : report.warnings.length > 0 ? 0xFEE75C : 0x57F287;
      const container = new ContainerBuilder();
      
      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        '### System Diagnostic & Performance Report\n' +
        'Live infrastructure latency and codebase health metrics.'
      ));
      
      container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**Live Infrastructure**\n` +
        `${wsIcon} **Discord Gateway:** ${wsPing}ms\n` +
        `${dbStatusIcon} **Database:** ${dbPing}\n` +
        `${erlcIcon} **ER:LC API:** ${erlcText}\n` +
        `${bannerIcon} **Banner Channel:** ${bannerText}\n` +
        `${hbIcon} **Heartbeat:** ${heartbeatText}`
      ));

      container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

      container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `**Runtime & Deploy**\n` +
        `<a:checkmark:1482036290022015014> **Bot Version:** ${botLabel || (botCommit !== 'unknown' ? botCommit : 'unknown')}\n` +
        `**Uptime:** ${upText} · **Memory:** ${memText} · **Node:** v${process.version.replace(/^v/, '')} · **Restarts:** ${restartsText}`
      ));

      container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

      if (report.failed.length > 0) {
        const failedText = report.failed.map(f => `**${f.file}**\n\`└─ Error:\` *${f.reason}*`).join('\n');
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**<a:xmark:1482372774684000306> Critical Structural Failures**\n${failedText}`));
      } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**<a:checkmark:1482036290022015014> Critical Status**\nNo critical failures. Core file structures intact.`));
      }

      container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

      if (report.warnings.length > 0) {
        const warningText = report.warnings.map(w => `**${w.file}**\n${w.problems.map(p => `- ${p}`).join('\n')}`).join('\n\n');
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**<:hazard:1516053028258451456> Static Code Warnings**\n${warningText}`));
      } else {
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`**<:hazard:1516053028258451456> Static Code Warnings**\nClean. No optimizations required.`));
      }

      if (report.loadTimes.length > 0) {
        container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
        container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `**<:developerr:1516086278142300210> Heavy Load Times (Event Loop Blockers)**\n` +
          `These files took >50ms to parse, which can delay the bot's startup and response times:\n` +
          report.loadTimes.join('\n')
        ));
      }

      return await interaction.editReply({ 
        components: [container.toJSON()], 
        flags: MessageFlags.IsComponentsV2 
      });

    } catch (globalErr) {
      console.error(globalErr);
      return await interaction.editReply({ 
        components: [buildStatusContainer(0xED4245, '<a:xmark:1482372774684000306> Critical Scan Failure', `The scan framework failed to complete: \`${globalErr.message}\``).toJSON()],
        flags: MessageFlags.IsComponentsV2 
      });
    }
  }
};