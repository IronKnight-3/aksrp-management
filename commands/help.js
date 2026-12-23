const {
  SlashCommandBuilder,
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  PermissionFlagsBits
} = require('discord.js');

function emojiMention(e) {
  return `<${e.animated ? 'a' : ''}:${e.name}:${e.id}>`;
}

const CATEGORIES = {
  moderation: {
    label: 'Moderation',
    description: 'Member safety, moderation actions, and case records',
    emoji: { id: '1516048706707914903', name: 'cmgt' },
    color: 0xED4245,
    access: { type: 'role', roleId: '1459609014865236030' },
    commands: [
      { name: 'warn',            description: 'Issue a formal warning and record it in moderation history.' },
      { name: 'timeout',         description: 'Apply a preset timeout to a server member.' },
      { name: 'timeout-remove',  description: 'Remove an active timeout from a server member.' },
      { name: 'kick',            description: 'Remove a member from this server and record the action.' },
      { name: 'ban',             description: 'Ban a member from this server and record the action.' },
      { name: 'unban',           description: 'Remove a user’s server ban and provide a rejoin invitation.' },
      { name: 'ban-request',     description: 'Submit a ban request for management review with evidence.' },
      { name: 'quarantine',      description: 'Apply or remove a member’s quarantine status.' },
      { name: 'lockdown',        description: 'Restrict channel access or restore the previous permissions.' },
      { name: 'purge',           description: 'Delete a selected number of recent messages from this channel.' },
      { name: 'history',         description: 'Review recorded moderation cases for a member.' },
      { name: 'clearcase',       description: 'Remove a moderation case from the recorded history.' },
      { name: 'staffstats',      description: 'View recorded moderation activity for a staff member.' },
      { name: 'reset-modstats',  description: 'Clear recorded moderation statistics after confirmation.' },
      { name: 'raid-mode',       description: 'Manage raid response mode and its associated lockdown.' }
    ]
  },
  administration: {
    label: 'Administration',
    description: 'Server configuration, backups, and bot administration',
    emoji: { id: '1509564951487057970', name: 'internet' },
    color: 0x5865F2,
    access: { type: 'permission', flag: PermissionFlagsBits.Administrator },
    commands: [
      { name: 'botconfig',       description: 'Configure the bot’s server nickname or activity status.' },
      { name: 'marketplace',     description: 'Manage the marketplace queue, give items for free, or revoke access.' },
      { name: 'backup',          description: 'Save a manual snapshot of server roles, channels, and settings.' },
      { name: 'backup-load restore', description: 'Restore a saved snapshot after owner confirmation; replaces server structure.' },
      { name: 'backup-load delete', description: 'Permanently delete one selected saved snapshot.' },
      { name: 'ranksync',        description: 'Synchronize ER:LC staff permissions with configured Discord roles.' },
      { name: 'ticket',          description: 'Manage support tickets, ticket access, and ticket settings.' },
      { name: 'setup-metrics',   description: 'Create the server’s member and activity tracking channels.' },
      { name: 'role',            description: 'Assign or remove a role from a server member.' },
      { name: 'roleall',         description: 'Assign or remove a role for all server members.' },
      { name: 'rolemembers',     description: 'List members who currently hold a selected role.' },
      { name: 'nick',            description: 'Change or reset a member’s server nickname.' },
      { name: 'slowmode',        description: 'Set or disable the message slowmode for this channel.' },
      { name: 'sticky',          description: 'Create or remove the sticky message for this channel.' },
      { name: 'embed',           description: 'Publish a formatted embed from a JSON definition.' },
      { name: 'say',             description: 'Post a message in this channel as the bot.' },
      { name: 'partner',         description: 'Create and manage community partnerships.' },
      { name: 'activity-check',  description: 'Start an attendance check for members of a selected role.' },
      { name: 'activity-report', description: 'Summarize recent chat activity for members of a selected role.' },
      { name: 'reload',          description: 'Restart the bot gracefully to load updated files.' },
      { name: 'debug',           description: 'Run staff-only diagnostics for the bot’s services.' },
      { name: 'shutdown',        description: 'Stop the bot process. Bot owner only.' },
      { name: 'giveaway',        description: 'Create giveaways and manage their winner selections.' },
      { name: 'announcement',    description: 'Draft and publish a staff announcement.' },
      { name: 'ai',              description: 'Configure the AI assistant for this server.' },
      { name: '-verificationpanel', description: 'Post the Roblox verification panel in this channel.' },
      { name: '-topic',          description: 'Post a discussion topic, optionally using your own text.' }
    ]
  },
  erlc: {
    label: 'ERLC Commands',
    description: 'ER:LC server operations, records, and staff sessions',
    emoji: { id: '1515840433547116685', name: 'id_card' },
    color: 0xE67E22,
    access: { type: 'role', roleId: '1459609014865236034' },
    commands: [
      { name: 'erlc-command',    description: 'Send an administrative command to the configured ER:LC server.' },
      { name: 'erlc-info',       description: 'View the live status of the configured ER:LC server.' },
      { name: 'punishment clear', description: 'Clear an ER:LC punishment by its record ID.' },
      { name: 'punishment create', description: 'Record and apply an ER:LC warning, kick, ban, or BOLO.' },
      { name: 'roblox-info',     description: 'Look up a Roblox profile and bot-recorded ER:LC punishment history.' },
      { name: 'session panel',    description: 'Create or refresh the ER:LC session control panel.' },
      { name: 'session startup',  description: 'Publish the ER:LC session start announcement.' },
      { name: 'session full',     description: 'Announce that the ER:LC session has reached capacity.' },
      { name: 'session boost',    description: 'Invite members to join a low-population ER:LC session.' },
      { name: 'session shutdown', description: 'Announce the end of the ER:LC session.' },
      { name: 'session vote',     description: 'Open a vote to determine whether an ER:LC session should start.' },
      { name: 'shift',           description: 'Manage staff shifts, review shift history, and view the leaderboard.' },
      { name: 'loa',             description: 'Request or review a staff leave of absence.' }
    ]
  },
  staffManagement: {
    label: 'Staff Management',
    description: 'Staff promotions, rank management, and coverage requests',
    emoji: { id: '1516048706707914903', name: 'cmgt' },
    color: 0xF1C40F,
    access: { type: 'role', roleId: '1482035269480747250' },
    commands: [
      { name: 'promote', description: 'Record and announce a staff promotion.' },
      { name: 'promotion manage', description: 'Review a staff member’s promotion history or void the latest entry.' },
      { name: 'staff-request', description: 'Notify eligible staff that ER:LC needs on-duty coverage.' }
    ]
  },
  staffInfractions: {
    label: 'Staff Infractions',
    description: 'Staff warnings, strikes, demotions, suspensions, and investigations',
    emoji: { id: '1516048706707914903', name: 'cmgt' },
    color: 0xE74C3C,
    access: { type: 'role', roleId: '1482033963781325002' },
    commands: [
      { name: 'infract', description: 'Record a staff warning, strike, demotion, suspension, investigation, or termination.' },
      { name: 'infraction view', description: 'View a staff member’s infraction history or your own record.' },
      { name: 'infraction case', description: 'Look up a staff infraction by its case number.' },
      { name: 'infraction void', description: 'Void an infraction and restore associated changes where possible.' },
      { name: 'infraction lift', description: 'End a suspension or investigation before its scheduled end.' }
    ]
  },
  staffTraining: {
    label: 'Staff Training',
    description: 'Schedule staff training, review trainee results, and request a session',
    emoji: { id: '1509563971190001764', name: 'members' },
    color: 0x3498DB,
    access: { type: 'public' },
    commands: [
      { name: 'training announce', description: 'Announce a capped training session when ER:LC meets the minimum player count (Administration → Training Requirements).' },
      { name: 'training result', description: 'Record a trainee’s scores and pass or fail result.' },
      { name: 'training request', description: 'Request a training during an active session, once per hour.' },
      { name: 'training cancel', description: 'Cancel your training announcement and notify registered trainees.' }
    ]
  },
  utility: {
    label: 'Utility',
    description: 'Member profiles, feedback, suggestions, and general bot information',
    emoji: { id: '1515840416107466853', name: 'arrow_right' },
    color: 0x2ECC71,
    access: { type: 'public' },
    commands: [
      { name: 'ping',        description: 'Check bot responsiveness and Discord connection latency.' },
      { name: 'serverinfo',  description: 'View key information and statistics for this server.' },
      { name: 'userinfo',    description: 'View profile and membership details for a server member.' },
      { name: 'afk',         description: 'Set your away status and an optional reason shown when mentioned.' },
      { name: 'feedback',    description: 'Submit a rating and feedback for a staff member.' },
      { name: 'suggestion',  description: 'Submit a server suggestion or review submitted suggestions.' },
      { name: 'about',       description: 'Learn what this bot does and which features it provides.' },
      { name: 'help',        description: 'Browse available bot commands by category.' },
      { name: '-ask',        description: 'Ask the AI assistant a question about the server or its rules.' },
      { name: 'ad',          description: 'View the official Arkansas State Roleplay advertisement.' }
    ]
  }
};

function canAccessCategory(member, category) {
  if (member.id === member.guild.ownerId) return true;
  const access = category.access;
  if (!access || access.type === 'public') return true;
  if (access.type === 'role') return member.roles.cache.has(access.roleId);
  if (access.type === 'permission') return member.permissions.has(access.flag);
  return false;
}

function categoryAccessDenial(category) {
  if (!category.access || category.access.type === 'public') return null;
  if (category.access.type === 'role') return { kind: 'role', roleId: category.access.roleId };
  if (category.access.type === 'permission') return { kind: 'permission', label: 'Administrator' };
  return null;
}

function buildCategoryContainer(key) {
  const category = CATEGORIES[key];
  if (!category) return null;

  const commandLines = category.commands
    .map(cmd => `> **/${cmd.name}**\n> ${cmd.description}`)
    .join('\n\n');

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${emojiMention(category.emoji)} ${category.label}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${category.description}`)
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(commandLines)
    );

  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Browse available bot commands by category.'),

  async execute(interaction) {
    await interaction.deferReply();
    const accessibleEntries = Object.entries(CATEGORIES).filter(([, category]) => canAccessCategory(interaction.member, category));
    const totalCommands = accessibleEntries.reduce((sum, [, c]) => sum + c.commands.length, 0);

    // FIXED: Changed to use the actual Server Name instead of the bot's username
    const mainContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <:cmgt:1516048706707914903> ${interaction.guild.name} - Help`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `Find commands for moderation, server administration, ER:LC operations, staff management, and member tools. The list reflects the categories available to you.\n\n` +
          `> **Categories:** \`${accessibleEntries.length}\`\n` +
          `> **Total Commands:** \`${totalCommands}\``
        )
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# Select a category below to view its commands and descriptions. Only you can use this menu.`
        )
      );

    const selectMenu = new StringSelectMenuBuilder()
      .setCustomId(`help_category_${interaction.user.id}`)
      .setPlaceholder('Select a command category...')
      .addOptions(
        accessibleEntries.map(([key, category]) => ({
          label: category.label,
          description: category.description,
          value: key,
          emoji: category.emoji
        }))
      );

    mainContainer.addActionRowComponents(new ActionRowBuilder().addComponents(selectMenu));

    await interaction.editReply({
      components: [mainContainer],
      flags: MessageFlags.IsComponentsV2
    });
  },

  buildCategoryContainer,
  canAccessCategory,
  categoryAccessDenial,
  CATEGORIES
};