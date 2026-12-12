const {
  SlashCommandBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, TextDisplayBuilder
} = require('discord.js');
const { sendCommand } = require('../utils/erlc');
const { denyMissingRole } = require('../utils/permissions');
const { memberHasTier, getRoleTier } = require('../utils/guildConfig');
const { getMemberSeniority, RANKS_BY_ID, TEAM_TAGS } = require('../utils/ranks');

const ERLC_COMMANDS = {
  kick:     { label: 'Kick',          erlcPrefix: ':kick',     tier: 'erlcStaffRoles',       needsInput: true,  inputLabel: 'Player username' },
  ban:      { label: 'Ban',           erlcPrefix: ':ban',      tier: 'erlcStaffRoles',       needsInput: true,  inputLabel: 'Player username' },
  log:      { label: 'Log',           erlcPrefix: ':log',      tier: 'erlcStaffRoles',       needsInput: true,  inputLabel: 'Log message' },
  pm:       { label: 'PM',            erlcPrefix: ':pm',       tier: 'erlcStaffRoles',       needsInput: true,  inputLabel: 'Player + message (e.g. "Name text")' },
  tp:       { label: 'Teleport',      erlcPrefix: ':tp',       tier: 'erlcStaffRoles',       needsInput: true,  inputLabel: 'Player(s) to teleport' },
  m:        { label: 'Announce (:m)', erlcPrefix: ':m',        tier: 'erlcSeniorStaffRoles', needsInput: true,  inputLabel: 'Announcement message' },
  h:        { label: 'Hint (:h)',     erlcPrefix: ':h',        tier: 'erlcSeniorStaffRoles', needsInput: true,  inputLabel: 'Hint text to display' },
  mod:      { label: 'Mod',           erlcPrefix: ':mod',      tier: 'erlcSeniorStaffRoles', needsInput: true,  inputLabel: 'Player username' },
  unmod:    { label: 'Unmod',         erlcPrefix: ':unmod',    tier: 'erlcSeniorStaffRoles', needsInput: true,  inputLabel: 'Player username' },
  admin:    { label: 'Admin',         erlcPrefix: ':admin',    tier: 'erlcSeniorStaffRoles', needsInput: true,  inputLabel: 'Player username' },
  unadmin:  { label: 'Unadmin',       erlcPrefix: ':unadmin',  tier: 'erlcSeniorStaffRoles', needsInput: true,  inputLabel: 'Player username' },
  shutdown: { label: 'Shutdown',      erlcPrefix: ':shutdown', tier: 'erlcSeniorStaffRoles', needsInput: false }
};

// Note: this replaces the old position-based "this role or higher"
// check (hasRoleOrHigher) with explicit list-membership via the
// erlcStaffRoles/erlcSeniorStaffRoles tiers configured in /config. This is
// a deliberate behavior change — list membership is far easier for a
// server admin to reason about through /config (add exactly the roles
// that should have access) than Discord role *position*, which has no
// visibility from inside a slash command and is easy to misconfigure.
//
// On top of the configured tiers, anyone at Management Team or higher
// on the utils/ranks.js ladder (their most senior managed role is in
// the Ownership or Management team) is always accepted — holding e.g.
// Senior Management or an Ownership rank must not be denied just
// because the exact tier role isn't on the list (reported bug: a
// Management+ user denied /erlc-command for lacking the literal
// Management Team tag role). The guild owner bypasses as always.

function hasManagementTeamOrHigher(interaction) {
  if (!interaction.member) return false;
  if (interaction.user.id === interaction.guild.ownerId) return true;
  let seniority = null;
  try {
    if (interaction.member.roles?.cache) seniority = getMemberSeniority(interaction.member);
    else if (Array.isArray(interaction.member.roles)) {
      for (const id of interaction.member.roles) {
        const r = RANKS_BY_ID.get(id);
        if (r && (!seniority || r.index < seniority.index)) seniority = r;
      }
    }
  } catch { seniority = null; }
  return !!seniority && (seniority.team === 'ownership' || seniority.team === 'management');
}

async function requireErlcCommandAccess(interaction, tier) {
  if (await memberHasTier(interaction.member, tier).catch(() => false)) return true;
  if (hasManagementTeamOrHigher(interaction)) return true;
  const roleIds = await getRoleTier(interaction.guild.id, tier).catch(() => []);
  await denyMissingRole(
    interaction,
    [...new Set([...(roleIds || []), TEAM_TAGS.management])],
    'Holding the Management Team role — or any higher rank on the ranks ladder (Ownership/Management teams) — also has access.'
  );
  return false;
}

function buildResultContainer({ success, command, message, error }) {
  return new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        success
          ? `### <a:checkmark:1482036290022015014> Command Sent\n\`\`\`${command}\`\`\`${message ? `\n${message}` : ''}`
          : `### <a:xmark:1482372774684000306> Command Failed\n\`\`\`${command}\`\`\`\n**Error:** ${error}`
      )
    );
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('erlc-command')
    .setDescription('Run a command in the ER:LC private server.')
    .addStringOption(option =>
      option.setName('command')
        .setDescription('The ER:LC command to run')
        .setRequired(true)
        .addChoices(
          { name: 'Kick', value: 'kick' },
          { name: 'Ban', value: 'ban' },
          { name: 'Log', value: 'log' },
          { name: 'PM', value: 'pm' },
          { name: 'Teleport (:tp)', value: 'tp' },
          { name: 'Announce (:m)', value: 'm' },
          { name: 'Hint (:h)', value: 'h' },
          { name: 'Mod', value: 'mod' },
          { name: 'Unmod', value: 'unmod' },
          { name: 'Admin', value: 'admin' },
          { name: 'Unadmin', value: 'unadmin' },
          { name: 'Shutdown', value: 'shutdown' }
        )),

  ERLC_COMMANDS,
  hasManagementTeamOrHigher,
  requireErlcCommandAccess,

  async execute(interaction) {
    const cmdKey = interaction.options.getString('command');
    const cmdDef = ERLC_COMMANDS[cmdKey];

    if (!cmdDef) {
      return interaction.reply({ content: 'Unknown command.', flags: MessageFlags.Ephemeral });
    }

    if (!(await requireErlcCommandAccess(interaction, cmdDef.tier))) return;

    // Shutdown needs no text input, but is destructive enough to warrant an
    // explicit confirm step rather than firing immediately on selection.
    if (cmdKey === 'shutdown') {
      const confirmRow = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('erlc_shutdown_confirm').setLabel('Confirm Shutdown').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId('erlc_shutdown_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
      );

      await interaction.reply({
        content: '<:hazard:1516053028258451456> This will shut down the live ER:LC server. Are you sure?',
        components: [confirmRow],
        flags: MessageFlags.Ephemeral
      });

      const reply = await interaction.fetchReply();
      const confirmation = await reply.awaitMessageComponent({
        filter: i => i.user.id === interaction.user.id,
        time: 30000
      }).catch(() => null);

      if (!confirmation || confirmation.customId === 'erlc_shutdown_cancel') {
        return interaction.editReply({ content: 'Shutdown cancelled.', components: [] }).catch(() => null);
      }

      await confirmation.deferUpdate();
      const command = cmdDef.erlcPrefix;

      try {
        const result = await sendCommand(interaction.guild.id, command);
        return interaction.editReply({
          content: null,
          components: [buildResultContainer({ success: true, command, message: result?.message })],
          flags: MessageFlags.IsComponentsV2
        });
      } catch (err) {
        return interaction.editReply({
          content: null,
          components: [buildResultContainer({ success: false, command, error: err.message })],
          flags: MessageFlags.IsComponentsV2
        });
      }
    }

    // Every other command needs a text argument — collected via modal.
    const modal = new ModalBuilder()
      .setCustomId(`erlc_modal_${cmdKey}`)
      .setTitle(`ER:LC — ${cmdDef.label}`);

    const input = new TextInputBuilder()
      .setCustomId('erlc_input_value')
      .setLabel(cmdDef.inputLabel)
      .setStyle(TextInputStyle.Short)
      .setRequired(true);

    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return interaction.showModal(modal);
  },

  buildResultContainer
};