const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MessageFlags
} = require('discord.js');

const { SCOPE_RULES, getLiveContextBlock } = require('../utils/aiContext');

// Groq gives a free API tier (no credit card required) — get a key at
// https://console.groq.com -> API Keys, then put it in your .env as
// GROQ_API_KEY=gsk_...
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL         = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';
const MAX_TOKENS     = 1024;

// Discord text-display components have a per-block length cap. Stay under
// it with a safety margin and split long answers across multiple messages.
const MAX_CHUNK_CHARS = 3800;

// Simple per-user cooldown so a chatty channel can't burn through the
// free-tier rate limit in seconds. Not persisted — resets on restart.
const COOLDOWN_MS = 8000;
const lastUsed = new Map();

function isOnCooldown(userId) {
  const last = lastUsed.get(userId);
  if (!last) return 0;
  const remaining = COOLDOWN_MS - (Date.now() - last);
  return remaining > 0 ? remaining : 0;
}

async function askGroq(promptText, guild) {
  const liveContext = await getLiveContextBlock(guild).catch(() => '');

  const systemContent = [
    SCOPE_RULES,
    'Keep answers clear and reasonably concise unless the user explicitly asks for more detail. Do not use markdown headers.',
    liveContext
  ].filter(Boolean).join('\n\n');

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      messages: [
        {
          role: 'system',
          content: systemContent
        },
        { role: 'user', content: promptText }
      ]
    })
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => response.statusText);
    throw new Error(`Groq API returned ${response.status}: ${errBody.slice(0, 300)}`);
  }

  const data = await response.json();
  const text = data.choices?.[0]?.message?.content;
  return (text || '').trim() || 'The model returned an empty response.';
}

function chunkText(text, maxLen) {
  const chunks = [];
  let remaining = text;
  while (remaining.length > maxLen) {
    let splitAt = remaining.lastIndexOf('\n', maxLen);
    if (splitAt <= 0) splitAt = maxLen;
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

async function handleAskCommand(message, query) {
  if (!GROQ_API_KEY) {
    return message.reply({
      content: 'AI integration is not configured yet — an admin needs to set `GROQ_API_KEY` in the bot\'s environment. Get a free key at https://console.groq.com',
      allowedMentions: { repliedUser: false }
    });
  }

  const cooldownRemaining = isOnCooldown(message.author.id);
  if (cooldownRemaining > 0) {
    return message.reply({
      content: `Slow down — try again in ${Math.ceil(cooldownRemaining / 1000)}s.`,
      allowedMentions: { repliedUser: false }
    });
  }
  lastUsed.set(message.author.id, Date.now());

  const loadingContainer = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`<a:loading:1515849182207017020> **Thinking...**`)
    );

  const sentMsg = await message.reply({
    components: [loadingContainer],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { repliedUser: false }
  });

  try {
    const answer = await askGroq(query, message.guild);
    const chunks = chunkText(answer, MAX_CHUNK_CHARS);

    const firstContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <:cmgt:1516048706707914903> Ask AI`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Asked by ${message.author.toString()}: "${query}"`)
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(chunks[0])
      );

    await sentMsg.edit({
      components: [firstContainer],
      flags: MessageFlags.IsComponentsV2
    });

    for (let i = 1; i < chunks.length; i++) {
      const followContainer = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(chunks[i]));
      await message.channel.send({
        components: [followContainer],
        flags: MessageFlags.IsComponentsV2
      });
    }
  } catch (err) {
    console.error('Ask command fault:', err);
    const errorContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Request Failed\n\`${err.message}\``)
      );
    await sentMsg.edit({
      components: [errorContainer],
      flags: MessageFlags.IsComponentsV2
    }).catch(() => null);
  }
}

module.exports = { handleAskCommand };