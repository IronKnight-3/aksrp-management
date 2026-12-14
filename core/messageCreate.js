const { Afk, AiConfig, ContainerBuilder, MessageFlags, MessageStats, StickyMessage, TextDisplayBuilder, checkAutomod, client, erlcPunishments, mongoose, repostSticky, tickets } = require('./shared');

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  // Voice-channel text chat -> searchable VC transcripts on the Staff
  // page (30-day retention, staff-gated API). Fire-and-forget.
  if (message.channel?.type === 2 && message.content?.trim()) { // 2 = GuildVoice
    try { require('../utils/vcTranscripts').logVcTranscript({ guildId: message.guild.id, channelId: message.channel.id, channelName: message.channel.name || '', userId: message.author.id, kind: 'voicechat', text: message.content }); } catch {}
  }

  // ── AI Assistant prefix command: -ask <question> ──────────────────────────
  if (/^-ask(\s|$)/i.test(message.content.trim())) {
    console.log('[-ask] Command triggered.');
    
    if (mongoose.connection.readyState === 1 && AiConfig) {
      const aiConfig = await AiConfig.findOne({ guildId: message.guild.id }).catch(() => null);
      if (aiConfig && aiConfig.enabled === false) {
        return message.reply({
          content: 'The AI assistant module is currently disabled on this server.',
          allowedMentions: { repliedUser: false }
        }).catch(() => null);
      }
    }

    const query = message.content.trim().replace(/^-ask/i, '').trim();
    if (!query) {
      return message.reply({ content: 'Usage: `-ask <your question>`', allowedMentions: { repliedUser: false } });
    }
    
    try {
      const { handleAskCommand } = require('../commands/ask');
      await handleAskCommand(message, query);
    } catch (err) {
      console.error('-ask command fault:', err);
      await message.reply({
        content: `The ask command hit an error: \`${err.message}\``,
        allowedMentions: { repliedUser: false }
      }).catch(() => null);
    }
    return;
  }

  // ERLC command-log webhook channel
  if (message.channel.id === erlcPunishments.ERLC_COMMAND_LOG_CHANNEL_ID) {
    (async () => {
      const parsed = erlcPunishments.parseWebhookCommand(message);
      if (!parsed) return;
      await erlcPunishments.handleWebhookCommandMessage(client, message.guild, message)
        .catch(err => console.error('ERLC native moderation webhook fault:', err));
    })();
    return; 
  }

  if (mongoose.connection.readyState === 1 && tickets.isTicketChannel(message.channel.id)) {
    tickets.bumpActivity(message.guild.id, message.channel.id).catch(err => console.error('Ticket activity bump fault:', err));
  }

  if (mongoose.connection.readyState === 1 && MessageStats) {
    MessageStats.updateOne(
      { userId: message.author.id, guildId: message.guild.id },
      { $inc: { count: 1 }, $set: { lastMessageAt: new Date() } },
      { upsert: true }
    ).catch(() => null);
  }

  if (message.author.id !== message.guild.ownerId) {
    checkAutomod(message).catch(err => console.error('Automod check fault:', err));
  }

  if (/^-verificationpanel(\s|$)/i.test(message.content.trim())) {
    const VERIFICATIONPANEL_OWNER_ID = '1173697225914859642';
    try {
      if (message.author.id !== VERIFICATIONPANEL_OWNER_ID) {
        return message.reply({ content: 'You do not have permission to post the verification panel.', allowedMentions: { repliedUser: false } });
      }
      const { buildVerificationPanel } = require('../commands/verification');
      await message.channel.send({ components: [buildVerificationPanel()], flags: MessageFlags.IsComponentsV2 });
      await message.delete().catch(() => null);
    } catch (err) {
      console.error('-verificationpanel fault:', err);
    }
    return;
  }

  if (/^-applicationpanel(\s|$)/i.test(message.content.trim())) {
    try {
      if (message.author.id !== message.guild.ownerId) {
        return message.reply({ content: 'Only the server owner can post the application panel.', allowedMentions: { repliedUser: false } });
      }
      const applications = require('../utils/applicationWorkflow');
      const channel = await message.guild.channels.fetch(applications.PANEL_CHANNEL_ID).catch(() => null);
      if (channel?.isTextBased()) {
        await channel.send({ components: [await applications.buildPanel(null, message.guild)], flags: MessageFlags.IsComponentsV2 });
      }
      await message.delete().catch(() => null);
    } catch (err) {
      console.error('-applicationpanel fault:', err);
    }
    return;
  }

  if (/^-topic(\s|$)/i.test(message.content.trim())) {
    try {
      const args = message.content.trim().replace(/^-topic\s*/i, '').split(/\s+/).filter(Boolean);
      const { execute } = require('../commands/topic');
      await execute(message, args);
    } catch (err) {
      console.error('-topic command fault:', err);
    }
    return;
  }

    // ── AFK prefix command: -afk <reason> (same logic as the /afk slash
  // command in commands/afk.js; reason is optional and falls back to the
  // dashboard default AFK reason). Must stay ABOVE the auto-clear AFK
  // logic at the bottom of this handler and return immediately. ────────
  if (/^-afk(\s|$)/i.test(message.content.trim())) {
    try {
      const args = message.content.trim().replace(/^-afk\s*/i, '').trim();
      const { executePrefix } = require('../commands/afk');
      await executePrefix(message, args);
    } catch (err) {
      console.error('-afk command fault:', err);
    }
    return;
  }

if (mongoose.connection.readyState !== 1) return;

  if (message.mentions.users.size > 0) {
    for (const [userId, user] of message.mentions.users) {
      if (userId === message.author.id) continue;
      const targetAfk = await Afk.findOne({ userId });
      if (targetAfk) {
        const unixTime = Math.floor(new Date(targetAfk.timestamp).getTime() / 1000);
        await message.reply({
          content: `**${user.username}** is currently **AFK**: "${targetAfk.reason}" (<t:${unixTime}:R>)`,
          allowedMentions: { repliedUser: false }
        });
        targetAfk.mentions.push({ userId: message.author.id, messageUrl: message.url, timestamp: new Date() });
        if (targetAfk.mentions.length > 25) targetAfk.mentions = targetAfk.mentions.slice(-25);
        await targetAfk.save();
      }
    }
  }

  const authorAfk = await Afk.findOne({ userId: message.author.id });
  if (authorAfk) {
    await Afk.deleteOne({ userId: message.author.id });
    const MAX_LISTED = 10;
    const total = authorAfk.mentions.length;
    let mentionedUsersList = 'No users were notified.';
    if (total > 0) {
      const listed = authorAfk.mentions.slice(-MAX_LISTED).reverse();
      mentionedUsersList = listed.map(m => `[Jump to message](${m.messageUrl}) - <@${m.userId}>`).join('\n');
      if (total > MAX_LISTED) mentionedUsersList += `\n-# +${total - MAX_LISTED} more ping(s) not shown`;
    }
    const afkContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `# AFK Status Removed\n**Reason:** ${authorAfk.reason}\n**Duration:** <t:${Math.floor(new Date(authorAfk.timestamp).getTime() / 1000)}:R>\n\n**Pings while you were away (${total}):**\n${mentionedUsersList}`
        )
      );
    await message.reply({
      components: [afkContainer],
      flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressEmbeds],
      allowedMentions: { repliedUser: false, users: [] }
    });
  }

  const sticky = await StickyMessage.findOne({ channelId: message.channel.id });
  if (sticky) await repostSticky(message.channel, sticky);
});