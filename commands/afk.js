const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const mongoose = require('mongoose');
const Afk = require('../models/Afk');
// Dashboard Personal Settings are stored in the shared `userpreferences`
// collection (written by the web API). Prefer the model file when present;
// fall back to an inline model on the same collection so /afk still picks
// up the dashboard's default AFK reason even if models/UserPreference.js
// hasn't been copied over yet.
let UserPreference = null;
try {
  UserPreference = require('../models/UserPreference');
} catch {
  UserPreference = mongoose.models.UserPreference || mongoose.model('UserPreference', new mongoose.Schema({
    discordId: { type: String, unique: true, index: true },
    afkDefault: { type: String, default: '' },
  }, { collection: 'userpreferences', strict: false }));
}

const settings = {
  offlineEmoji: '<:_offline:1516101632419561643>'
};

// ── Shared AFK logic (used by the /afk slash command AND the `-afk`
// prefix command in core/messageCreate.js, so both behave identically) ──
async function resolveAfkReason(userId, typedReason) {
  const typed = (typedReason || '').trim();
  if (typed) return typed;
  // Dashboard Personal Settings > Default AFK reason is used when no
  // reason is typed (a typed reason always takes precedence). Falls back
  // to plain 'AFK' when nothing is set.
  try {
    const pref = await UserPreference.findOne({ discordId: userId }).lean().catch(() => null);
    const fromDashboard = (pref?.afkDefault || '').trim();
    if (fromDashboard) return fromDashboard;
  } catch { /* fall back to plain 'AFK' below */ }
  return 'AFK';
}

function mentionsBlocked(reason) {
  return /@everyone|@here|<@&\d+>/.test(reason || '');
}

async function setAfk(userId, guildId, reason) {
  await Afk.findOneAndUpdate(
    { userId },
    { guildId, reason, timestamp: new Date() },
    { upsert: true, new: true }
  );
}

function buildAfkContainer(reason) {
  return new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `# <:check_mark:1515840419848786012> AFK Active\n` +
        `> <:arrow_right:1515840416107466853> **Reason:** ${reason}\n\n` +
        `-# *Typing in any channel will remove this status.*`
      )
    );
}

// Prefix variant: `-afk <reason>` typed in chat (core/messageCreate.js).
// Replies publicly (prefix commands can't be ephemeral), deletes the
// command message, and auto-deletes the confirmation after 10 seconds.
async function executePrefix(message, typedReason) {
  if (mongoose.connection.readyState !== 1) {
    return message.reply({
      content: settings.offlineEmoji + ' Unable to set AFK parameters. Try again shortly.',
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
  const reason = await resolveAfkReason(message.author.id, typedReason);
  if (mentionsBlocked(reason)) {
    return message.reply({
      content: '<a:xmark:1482372774684000306> Your AFK reason cannot contain `@everyone`, `@here`, or role mentions.',
      allowedMentions: { parse: [] },
    }).catch(() => null);
  }
  await setAfk(message.author.id, message.guild.id, reason);
  const sent = await message.reply({
    components: [buildAfkContainer(reason)],
    flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressEmbeds],
    allowedMentions: { repliedUser: false },
  }).catch(() => null);
  await message.delete().catch(() => null);
  if (sent) setTimeout(() => sent.delete().catch(() => null), 10000);
  return sent;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('afk')
    .setDescription('Set an AFK status that notifies users who mention you.')
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Why are you going away? (Optional)')
        .setRequired(false)),

  executePrefix,

  async execute(interaction) {
    if (mongoose.connection.readyState !== 1) {
      return interaction.reply({
        content: settings.offlineEmoji + 'Unable to set AFK parameters. Try again shortly.'
      });
    }

    const rawReason = await resolveAfkReason(interaction.user.id, interaction.options.getString('reason'));

    // ── Block @everyone, @here, and Role Pings ──
    if (mentionsBlocked(rawReason)) {
      return interaction.reply({
        content: '<a:xmark:1482372774684000306> Your AFK reason cannot contain `@everyone`, `@here`, or role mentions.'
      });
    }

    const reason = rawReason;
    await interaction.deferReply();

    await setAfk(interaction.user.id, interaction.guild.id, reason);

    return interaction.editReply({
      components: [buildAfkContainer(reason)],
      flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressEmbeds]
    });
  }
};
