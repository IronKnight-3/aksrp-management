const MarketplaceAd = require('../models/MarketplaceAd');
const MarketplaceConfig = require('../models/MarketplaceConfig');
const Giveaway = require('../models/Giveaway');
const { buildGiveawayContainer } = require('../commands/giveaway');
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, TextDisplayBuilder, MessageFlags } = require('discord.js');

const COOLDOWN_MS = 5 * 24 * 60 * 60 * 1000; 
const AD_CHANNEL_ID = process.env.AD_CHANNEL_ID || '1526591478841737296';
const LOG_CHANNEL_ID = process.env.MARKETPLACE_LOG_CHANNEL_ID || '1459609025783136397';

const TIERS = {
  '1900140583': { name: 'No Ping Ad', ping: 'none', type: 'ad' },
  '1899559532': { name: '@here Ping Ad', ping: 'here', type: 'ad' },
  '1900255554': { name: '@everyone Ping Ad', ping: 'everyone', type: 'ad' },
  '1899127503': { name: 'Sponsored Giveaway', ping: 'everyone', type: 'giveaway' },
  '1899247606': { name: 'AKSRP Plus', roleId: '1459609014840328385', type: 'role' },
  '1899571639': { name: 'AKSRP Premium', roleId: '1459609014840328386', type: 'role' }
};

async function checkOwnership(robloxId, gamepassId) {
  try {
    const apiKey = process.env.ROBLOX_API_KEY;
    if (!apiKey) return false;

    const url = `https://apis.roblox.com/cloud/v2/users/${robloxId}/inventory-items?filter=gamePassIds=${gamepassId}`;
    const res = await fetch(url, {
      headers: { 'x-api-key': apiKey, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    });

    if (!res.ok) return false;
    const data = await res.json();
    return data.inventoryItems && data.inventoryItems.length > 0; 
  } catch (e) {
    return false;
  }
}

async function checkVcNameSafety(name) {
  if (!process.env.GROQ_API_KEY) return true;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        temperature: 0.0,
        messages: [
          { role: 'system', content: 'You are a basic word filter for a gaming Discord server. You MUST allow normal words, gaming terms (like Minecraft, Roblox, Castle), and casual greetings (like hey, hello). ONLY flag the name if it contains explicit sexual content, severe hate speech, racist slurs, or extreme profanity. If the name is safe, reply with EXACTLY the word "SAFE". If it violates these rules, reply with EXACTLY the word "UNSAFE".' },
          { role: 'user', content: name }
        ],
        max_tokens: 10
      })
    });
    const data = await res.json();
    const response = data.choices?.[0]?.message?.content?.trim().toUpperCase() || '';
    return !response.includes('UNSAFE');
  } catch (e) {
    return true; 
  }
}

async function processQueue(client) {
  const guild = client.guilds.cache.first(); 
  if (!guild) return;

  let config = await MarketplaceConfig.findOne({ guildId: guild.id });
  if (!config) config = await MarketplaceConfig.create({ guildId: guild.id });

  const now = Date.now();
  if (now - new Date(config.lastPostedAt).getTime() < COOLDOWN_MS) return; 

  // Sort by Priority First (true > false), then oldest queued
  const nextAd = await MarketplaceAd.findOne({ guildId: guild.id, status: 'queued' })
    .sort({ priority: -1, queuedAt: 1 });
    
  if (!nextAd) return; 

  const channel = await client.channels.fetch(AD_CHANNEL_ID).catch(() => null);
  if (!channel) return;

  const tier = TIERS[nextAd.gamepassId];
  if (!tier) {
    nextAd.status = 'denied';
    await nextAd.save();
    return;
  }

  let pingText = tier.ping === 'here' ? '@here' : tier.ping === 'everyone' ? '@everyone' : '';

  try {
    if (tier.type === 'giveaway') {
      const giveawayId = `GWAY-${Date.now().toString(36).toUpperCase()}`;
      const endTime = new Date(Date.now() + 3 * 86400000); 
      const unixEnd = Math.floor(endTime.getTime() / 1000);
      
      const container = buildGiveawayContainer({
        prize: nextAd.giveawayPrize || 'Sponsored Giveaway', 
        hostMention: `<@${nextAd.userId}>`,
        pingContent: '@everyone',
        entries: 0,
        winners: 1,
        unixEnd,
        giveawayId
      });

      const outMsg = await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
      
      await Giveaway.create({
        messageId: outMsg.id,
        channelId: channel.id,
        guildId: guild.id,
        prize: nextAd.giveawayPrize || 'Sponsored Giveaway', 
        winnerCount: 1,
        endTime,
        entries: [],
        ended: false,
        hostId: nextAd.userId,
        pingContent: '@everyone'
      });
    } else {
      await channel.send({ content: `${pingText ? pingText + '\n' : ''}${nextAd.adContent}`, allowedMentions: { parse: ['everyone'] } });
    }

    nextAd.status = 'posted';
    nextAd.postedAt = new Date();
    await nextAd.save();

    config.lastPostedAt = new Date();
    await config.save();

    const logChannel = await client.channels.fetch(LOG_CHANNEL_ID).catch(() => null);
    if (logChannel) {
      await logChannel.send({
        components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `### <:document:1515840428996562946> Ad Posted\n**User:** <@${nextAd.userId}>\n**Tier:** ${tier.name}\n**Priority:** ${nextAd.priority ? 'Yes' : 'No'}\n**Content:**\n${nextAd.adContent}`
        ))],
        flags: MessageFlags.IsComponentsV2
      }).catch(() => null);
    }
  } catch (e) {
    console.error('Failed to post ad:', e);
  }
}

function startQueueLoop(client) {
  setInterval(() => processQueue(client), 60000); 
}

module.exports = { TIERS, checkOwnership, checkVcNameSafety, startQueueLoop, processQueue };