const { ContainerBuilder, TextDisplayBuilder, MessageFlags } = require('discord.js');
const { memberHasTier } = require('../utils/guildConfig');

const DEFAULT_TOPIC_FALLBACK = 'What is one thing you have always wanted to learn?';

async function getTopicFromWikiHow() {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const response = await fetch('https://www.wikihow.com/100-Questions', {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      signal: controller.signal
    }).finally(() => clearTimeout(timeout));

    const html = await response.text();
    const matches = [...html.matchAll(/<li[^>]*>([^<]+(?:\?|:)[^<]*)<\/li>/gi)]
      .map(match => match[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim())
      .filter(text => text && text.includes('?'));

    if (matches.length > 0) {
      const choice = matches[Math.floor(Math.random() * matches.length)];
      return choice.replace(/^[-•\s]+/, '');
    }
  } catch (error) {
    console.error('Failed to fetch a topic from WikiHow:', error.message);
  }

  return DEFAULT_TOPIC_FALLBACK;
}

module.exports = {
  name: 'topic',
  description: 'Post a topic change notice, optionally with a specific new topic.',

  async execute(message, args) {
    // Same tier as /warn and /timeout - this is a lower-severity
    // moderation action (steering a conversation, not punishing anyone).
    // memberHasTier already includes the guild-owner bypass.
    if (!(await memberHasTier(message.member, 'moderationRoles'))) {
      return message.reply({
        content: 'You do not have permission to use this command.',
        allowedMentions: { repliedUser: false }
      });
    }

    const providedTopic = args.join(' ').trim();
    const topic = providedTopic || await getTopicFromWikiHow();

    const container = new ContainerBuilder().addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `## Topic Change\n\n` +
        `> The Management Team has determined that this conversation is creating unnecessary conflict and disrupting the community. This topic is now considered closed. Please change the subject immediately. Continued discussion may result in moderation action.\n\n` +
        `> **New Topic:** \`${topic}\``
      )
    );

    if (message.deletable) {
      await message.delete().catch(() => null);
    }

    return message.channel.send({
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      allowedMentions: { parse: [] }
    });
  }
};