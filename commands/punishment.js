const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const ErlcPunishment = require('../models/ErlcPunishment');
const Verification = require('../models/Verification');
const erlc = require('../utils/erlc');
const { buildRobloxProfileLink, ERLC_MOD_LOG_CHANNEL_ID, BOLO_APPROVER_ROLE_ID, BOLO_LOG_CHANNEL_ID, canLogBans, createPunishment, resolvePunishmentTarget } = require('../utils/erlcPunishments');
const { denyMissingRole } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('punishment')
    .setDescription('Manage ERLC in-game punishment records.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addSubcommand(sub =>
      sub.setName('create')
        .setDescription('Log an ERLC punishment directly from Discord.')
        .addStringOption(option =>
          option.setName('type')
            .setDescription('The type of punishment')
            .setRequired(true)
            .addChoices(
              { name: 'Warning', value: 'warning' },
              { name: 'Kick', value: 'kick' },
              { name: 'Ban', value: 'ban' },
              { name: 'BOLO', value: 'bolo' }
            ))
        .addStringOption(option =>
          option.setName('username')
            .setDescription('The Roblox username to punish')
            .setRequired(true))
        .addStringOption(option =>
          option.setName('reason')
            .setDescription('Reason for this punishment')
            .setRequired(true)))
    .addSubcommand(sub =>
      sub.setName('clear')
        .setDescription('Clear a logged ERLC punishment by its ID.')
        .addStringOption(option =>
          option.setName('id')
            .setDescription('The punishment ID, e.g. ERLC-WARN-ABC123')
            .setRequired(true))
        .addStringOption(option =>
          option.setName('reason')
            .setDescription('Why this punishment is being cleared')
            .setRequired(false))),

  async execute(interaction) {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'create') return handleCreate(interaction);
    if (subcommand === 'clear') return handleClear(interaction);
  }
};

async function handleCreate(interaction) {
  const type = interaction.options.getString('type');
  const username = interaction.options.getString('username').trim();
  const reason = interaction.options.getString('reason');

  if (type === 'ban') {
    const authorized = await canLogBans(interaction.guild, interaction.user.id);
    if (!authorized) {
      return denyMissingRole(interaction, BOLO_APPROVER_ROLE_ID, 'or the Administrator permission');
    }
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  // Attribute the case to the staff member's linked Roblox account where
  // possible, so it reads consistently with in-game-logged punishments.
  const staffLink = await Verification.findOne({ discordId: interaction.user.id }).catch(() => null);
  const staffRoblox = staffLink?.robloxId ? await erlc.resolveRobloxId(staffLink.robloxId).catch(() => null) : null;
  const loggedByUsername = staffRoblox?.name || interaction.user.tag;
  const loggedById = staffLink?.robloxId || null;

  // Resolve the target now so kick/ban can be sent to the actual in-game
  // username rather than whatever casing/partial text was typed.
  const resolved = await resolvePunishmentTarget(username, []);
  const resolvedUsername = resolved?.name || username;

  if (type === 'kick' || type === 'ban') {
    try {
      await erlc.sendCommand(interaction.guild.id, `:${type} ${resolvedUsername} ${reason}`);
    } catch (err) {
      console.error(`ERLC ${type} send fault:`, err.message);
      return interaction.editReply({ content: `ER:LC rejected the ${type}; no punishment record was created. ${err.message}` });
    }
  }

  let doc;
  try {
    doc = await createPunishment(interaction.client, interaction.guild, {
      type,
      targetRaw: resolvedUsername,
      reason,
      loggedByUsername,
      loggedById,
      skipBanPermissionCheck: true // already gated above via the Discord-side check
    });
  } catch (err) {
    console.error('ERLC punishment record creation fault:', err);
    return interaction.editReply({ content: `The in-game action was sent, but its punishment record could not be saved: ${err.message}` });
  }

  if (!doc) {
    return interaction.editReply({ content: `That BOLO is already pending for **${resolvedUsername}** — no duplicate created.` });
  }

  const profileLink = buildRobloxProfileLink(doc.robloxId);
  const typeLabels = { warning: 'Warning', kick: 'Kick', ban: 'Ban', bolo: 'BOLO' };
  const confirmContainer = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <a:checkmark:1482036290022015014> ${typeLabels[type]} Logged\n` +
        `> **Punishment ID:** \`${doc.punishmentId}\`\n` +
        `> **Player:** ${doc.robloxUsername}${profileLink ? ` ([Profile](${profileLink}))` : ''}\n` +
        `> **Logged By:** ${interaction.user.toString()}\n` +
        `> **Reason:** ${reason}` +
        (type === 'bolo' ? `\n\nThis BOLO is pending approval in <#${BOLO_LOG_CHANNEL_ID}>.` : '')
      )
    );

  return interaction.editReply({ components: [confirmContainer], flags: MessageFlags.IsComponentsV2 });
}

async function handleClear(interaction) {
  const punishmentId = interaction.options.getString('id').trim().toUpperCase();
  const clearReason = interaction.options.getString('reason') || 'No reason provided';

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const doc = await ErlcPunishment.findOne({ punishmentId });
  if (!doc) {
    return interaction.editReply({ content: `No punishment found with ID \`${punishmentId}\`.` });
  }
  if (doc.status === 'cleared') {
    return interaction.editReply({ content: `Punishment \`${punishmentId}\` has already been cleared.` });
  }

  if (doc.type === 'ban' && doc.status === 'active') {
    try {
      await erlc.sendCommand(interaction.guild.id, `:unban ${doc.robloxUsername}`);
    } catch (err) {
      return interaction.editReply({ content: `The ER:LC ban could not be removed, so the record remains active. ${err.message}` });
    }
  }

  doc.status = 'cleared';
  doc.clearedBy = interaction.user.id;
  doc.clearedAt = new Date();
  await doc.save();

  const profileLink = buildRobloxProfileLink(doc.robloxId);
  const confirmContainer = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <a:checkmark:1482036290022015014> Punishment Cleared\n` +
        `> **Punishment ID:** \`${doc.punishmentId}\`\n` +
        `> **Type:** ${doc.type}\n` +
        `> **Player:** ${doc.robloxUsername}${profileLink ? ` ([Profile](${profileLink}))` : ''}\n` +
        `> **Cleared By:** ${interaction.user.toString()}\n` +
        `> **Clear Reason:** ${clearReason}`
      )
    );

  await interaction.editReply({ components: [confirmContainer], flags: MessageFlags.IsComponentsV2 });

  const logChannel = await interaction.guild.channels.fetch(ERLC_MOD_LOG_CHANNEL_ID).catch(() => null);
  if (logChannel) {
    await logChannel.send({ components: [confirmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
  }
}
