const { 
  SlashCommandBuilder, 
  PermissionFlagsBits, 
  ContainerBuilder,
  TextDisplayBuilder,
  MessageFlags
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

// ---------------------------------------------------------------------------
// CONFIGURATION
// ---------------------------------------------------------------------------
const ALLOWED_STAFF_ROLE_ID = '1482035269480747250'; // Role allowed to run this command

// Sensitive permissions that cannot be handed out or removed by this command
const DANGEROUS_PERMISSIONS = [
  PermissionFlagsBits.Administrator,
  PermissionFlagsBits.ManageRoles,
  PermissionFlagsBits.ManageGuild,
  PermissionFlagsBits.BanMembers,
  PermissionFlagsBits.KickMembers
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('role')
    .setDescription('Safely adds or removes a role from a user')
    .addSubcommand(subcommand =>
      subcommand
        .setName('add')
        .setDescription('Assigns a safe role to a server member')
        .addUserOption(option => option.setName('user').setDescription('The target member').setRequired(true))
        .addRoleOption(option => option.setName('role').setDescription('The role to assign').setRequired(true))
    )
    .addSubcommand(subcommand =>
      subcommand
        .setName('remove')
        .setDescription('Strips a safe role from a server member')
        .addUserOption(option => option.setName('user').setDescription('The target member').setRequired(true))
        .addRoleOption(option => option.setName('role').setDescription('The role to remove').setRequired(true))
    ),

  async execute(interaction) {
    // 1. ENFORCE COMMAND STAFF LOCK
    if (!interaction.member.roles.cache.has(ALLOWED_STAFF_ROLE_ID) && !interaction.member.permissions.has(PermissionFlagsBits.Administrator) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, ALLOWED_STAFF_ROLE_ID, 'or the Administrator permission');
    }

    const subcommand = interaction.options.getSubcommand();
    const targetUser = interaction.options.getUser('user');
    const role = interaction.options.getRole('role');
    const guild = interaction.guild;

    // Fetch the target member profile cleanly from cache or API
    const targetMember = await guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) {
      return interaction.reply({ content: '<a:xmark:1482372774684000306> Could not find that user in this server.', ephemeral: true });
    }

    // 2. CHECK FOR DANGEROUS PERMISSIONS IN THE REQUESTED ROLE
    const isDangerous = DANGEROUS_PERMISSIONS.some(perm => role.permissions.has(perm));
    if (isDangerous) {
      return interaction.reply({
        content: `<a:xmark:1482372774684000306> **Security Restriction:** Management of ${role} is blocked because it carries administrative, role management, or ban/kick permissions.`,
        ephemeral: true
      });
    }

    // 3. ROLE HIERARCHY PROTECTION (Ensure bot has power to manage it)
    const botMember = await guild.members.fetch(interaction.client.user.id);
    if (role.position >= botMember.roles.highest.position) {
      return interaction.reply({
        content: `<a:xmark:1482372774684000306> System Error: I cannot manage ${role} because it sits higher than my own highest role configuration in your integration settings.`,
        ephemeral: true
      });
    }

    await interaction.deferReply({ ephemeral: true });

    try {
      let title, description;

      if (subcommand === 'add') {
        if (targetMember.roles.cache.has(role.id)) {
          return interaction.editReply({ content: `<:hazard:1516053028258451456> ${targetUser.username} already possesses the ${role.name} role.` });
        }

        await targetMember.roles.add(role.id);
        title = '<a:checkmark:1482036290022015014> Role Assigned Successfully';
        description = `Successfully added the role ${role} to member ${targetUser}.`;

      } else if (subcommand === 'remove') {
        if (!targetMember.roles.cache.has(role.id)) {
          return interaction.editReply({ content: `<:hazard:1516053028258451456> ${targetUser.username} does not possess the ${role.name} role.` });
        }

        await targetMember.roles.remove(role.id);
        title = '<a:checkmark:1482036290022015014> Role Removed Successfully';
        description = `Successfully stripped the role ${role} from member ${targetUser}.`;
      }

      const responseContainer = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`# ${title}`)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(description)
        )
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`-# ${guild.name} • Role Management`)
        );

      await interaction.editReply({ components: [responseContainer], flags: MessageFlags.IsComponentsV2 });

    } catch (err) {
      console.error('Error executing secure role adjustment:', err);
      await interaction.editReply({ content: '<a:xmark:1482372774684000306> An unexpected error occurred while modifying this user\'s roles.' });
    }
  }
};