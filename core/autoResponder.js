const { ContainerBuilder, TextDisplayBuilder, MessageFlags } = require('discord.js');
const client = require('./shared').client;
const tickets = require('../utils/tickets');

const cooldowns = new Map();
const COOLDOWN_MS = 60 * 1000;

// Channels where the auto-responder should NEVER fire (support/ticket
// creation, rules, verification, marketplace, etc.) plus any active
// ticket channel. We also only respond in general chat channels.
const BLOCKED_CHANNEL_IDS = new Set([
  '1459609015381131429', // verification
  '1459609015381131436', // rules
  '1459609015381131437', // marketplace
  '1459609015809085492', // tickets panel
  '1573729808183992410', // applications
  '1579515400683651154', // report
]);

const FAQ_DATA = {
  verification: {
    regex: /\b(verify|verification|linked|link)\b/i,
    title: '<:roblox:1509564878560690356> Account Verification',
    content: 'To verify your Roblox account and gain access to the server, please head over to <#1459609015381131429> and follow the instructions.'
  },
  rules: {
    regex: /\b(rules?|guidelines?)\b/i,
    title: '<:document:1515840428996562946> Server Rules',
    content: 'You can read our full server rules and guidelines in <#1459609015381131436>. Please make sure you are familiar with them!'
  },
  marketplace: {
    regex: /\b(marketplace|paid ad|advert|gamepass|buy)\b/i,
    title: '<:robux:1515840439452696586> Marketplace',
    content: 'You can purchase Paid Advertisements and Premium packages in <#1459609015381131437>. Please read the guidelines before buying!\n-# **Boosters and Premium members get Priority Queue!**'
  },
  tickets: {
    regex: /\b(ticket|support)\b/i,
    title: '<:cmgt:1516048706707914903> Support Tickets',
    content: 'If you need assistance from our staff team, please go to <#1459609015809085492> and select the appropriate category from the dropdown menu.'
  },
  applications: {
    regex: /\b(apply|application|staff|police|lspd|fire|dot|sheriff|department|pd|fd)\b/i,
    title: '<:id_card:1515840433547116685> Department & Staff Applications',
    content: 'To apply for a department or staff team, please go to <#1573729808183992410> and click the "Apply now" button. Note: You must be verified first!'
  },
  partnerships: {
    regex: /\b(partner|partnership|affiliate)\b/i,
    title: '<:partnerships:1516048354449031281> Partnerships',
    content: 'Interested in partnering with Arkansas State Roleplay? Please open a **Partnership Request** ticket in <#1459609015809085492> and a Partnership Manager will assist you.\n\n**Requirements:**\n> • **Under 20 members:** 3 Representatives required\n> • **Under 50 members:** 2 Representatives required\n> • **50+ members:** 1 Representative required'
  },
  report: {
    regex: /\b(report|rule.?break|rdm|vdm)\b/i,
    title: '<:hazard:1516053028258451456> Reporting a Player',
    content: 'To report a player for breaking rules, please go to <#1579515400683651154> and click the **Submit report** button. Provide as much evidence as possible!'
  },
  boosts: {
    regex: /\b(boost|boosting|nitro)\b/i,
    title: '<:cheers:1515840421727834214> Server Boosting Perks',
    content: 'Thank you for considering boosting! Boosters receive:\n> • **Priority Marketplace Queue** (your ad skips the line)\n> • **Custom Private VC** (use `/vc manage` to customize it)\n> • A hoisted Booster role (sits above standard roles in the member list)\n> • Access to a private Booster-only chat'
  }
};

async function classifyWithAI(content) {
  if (!process.env.GROQ_API_KEY) return null;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        temperature: 0.0,
        max_tokens: 10,
        messages: [
          {
            role: 'system',
            content: 'Categorize the user message into exactly one of these: "verification", "rules", "marketplace", "tickets", "applications", "partnerships", "report", "boosts", or "none". Reply ONLY with the category name in lowercase. Do not add punctuation or explanation.'
          },
          { role: 'user', content }
        ]
      })
    });
    const data = await res.json();
    const reply = data.choices?.[0]?.message?.content?.trim().toLowerCase();
    return FAQ_DATA[reply] ? reply : null;
  } catch (e) {
    return null;
  }
}

module.exports = (client) => {
  client.on('messageCreate', async (message) => {
    if (message.author.bot || !message.guild) return;

    // Never respond in ticket channels or blocked channels
    if (tickets.isTicketChannel(message.channel.id)) return;
    if (BLOCKED_CHANNEL_IDS.has(message.channel.id)) return;

    // Only respond in general text channels (not threads, not ticket channels)
    if (message.channel.isThread()) return;

    const lastUsed = cooldowns.get(message.author.id) || 0;
    if (Date.now() - lastUsed < COOLDOWN_MS) return;

    // Only respond when the message looks like a genuine question/request
    // (contains a question mark or is a help request). This prevents
    // spamming auto-responses in normal conversation.
    const content = message.content.trim();
    if (content.length < 5) return;
    const isQuestion = content.includes('?') || /\b(how|what|where|when|why|can i|how do|how to|help|info|information)\b/i.test(content);
    if (!isQuestion) return;

    let matchedKey = null;

    for (const [key, data] of Object.entries(FAQ_DATA)) {
      if (data.regex.test(content)) {
        matchedKey = key;
        break;
      }
    }

    if (!matchedKey) {
      matchedKey = await classifyWithAI(content);
    }

    if (matchedKey) {
      cooldowns.set(message.author.id, Date.now());
      const faq = FAQ_DATA[matchedKey];

      const container = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`## ${faq.title}\n${faq.content}`)
        );

      await message.reply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { repliedUser: false }
      }).catch(() => null);
    }
  });

  console.log('[AutoResponder] Hybrid Regex/AI listener started.');
};
