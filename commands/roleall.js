const { 
  SlashCommandBuilder, PermissionFlagsBits, MessageFlags, 
  ContainerBuilder, TextDisplayBuilder 
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');

// Members are processed in concurrent batches instead of one at a time —
// discord.js's REST manager already queues and respects Discord's rate
// limits internally, so firing several requests at once is safe and gives
// a large speedup over a fully sequential await-in-a-loop.
const BATCH_SIZE = 5;

module.exports = {
  data: new SlashCommandBuilder()
    .setName('roleall')
    .setDescription('Mass add or remove a role for all members in the server')
    .addStringOption(option =>
      option.setName('action')
        .setDescription('Choose whether to add or remove the role')
        .setRequired(true)
        .addChoices(
          { name: 'Add Role', value: 'add' },
          { name: 'Remove Role', value: 'remove' }
        )
    )
    .addRoleOption(option =>
      option.setName('target-role')
        .setDescription('The role to give or take away from everyone')
        .setRequired(true)
    ),

  async execute(interaction) {
    const action = interaction.options.getString('action');
    const targetRole = interaction.options.getRole('target-role');

    // 1. STAFf PERMISSION LOCK
    const requiredStaffRole = '1482023429719724225';
    const memberRoles = interaction.member.roles.cache;
    const isStaff = memberRoles.has(requiredStaffRole) || interaction.member.permissions.has(PermissionFlagsBits.Administrator) || interaction.user.id === interaction.guild.ownerId;

    if (!isStaff) {
      return denyMissingRole(interaction, requiredStaffRole, 'or the Administrator permission');
    }

    // Role hierarchy protection check
    if (targetRole.position >= interaction.guild.members.me.roles.highest.position) {
      return interaction.reply({
        content: `<a:xmark:1482372774684000306> Configuration error: The role ${targetRole} is placed higher than or equal to my own highest role. I cannot manage it.`,
        flags: MessageFlags.Ephemeral
      });
    }

    // 2. INITIAL NOTIFICATION CONTAINER
    const processingContainer = new ContainerBuilder();
    processingContainer.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`<a:loading:1515849182207017020> **Executing mass-role modification sequence...**\n` +
        `Action: \`${action === 'add' ? 'Giving' : 'Removing'}\` ${targetRole} for everyone.\n` +
        `*This might take a brief moment depending on server population size.*`)
    );

    await interaction.reply({
      components: [processingContainer],
      flags: MessageFlags.IsComponentsV2
    });

    try {
      // Fetch all members to ensure cache is fully populated
      const members = await interaction.guild.members.fetch();
      const membersToProcess = [...members.values()].filter(m => !m.user.bot);
      let modifiedCount = 0;
      let lastProgressUpdate = Date.now();

      for (let i = 0; i < membersToProcess.length; i += BATCH_SIZE) {
        const batch = membersToProcess.slice(i, i + BATCH_SIZE);

        const results = await Promise.all(batch.map(async (member) => {
          try {
            if (action === 'add' && !member.roles.cache.has(targetRole.id)) {
              await member.roles.add(targetRole);
              return true;
            } else if (action === 'remove' && member.roles.cache.has(targetRole.id)) {
              await member.roles.remove(targetRole);
              return true;
            }
            return false;
          } catch {
            return false;
          }
        }));

        modifiedCount += results.filter(Boolean).length;

        // Only touch Discord with a progress edit every ~2 seconds, not every
        // batch — avoids spamming rate limits on the edit endpoint itself
        // while still showing the operation is alive for larger servers.
        const processed = Math.min(i + BATCH_SIZE, membersToProcess.length);
        if (Date.now() - lastProgressUpdate > 2000 && processed < membersToProcess.length) {
          lastProgressUpdate = Date.now();
          const progressContainer = new ContainerBuilder();
          progressContainer.addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `<a:loading:1515849182207017020> **Executing mass-role modification sequence...**\n` +
              `Action: \`${action === 'add' ? 'Giving' : 'Removing'}\` ${targetRole} for everyone.\n\n` +
              `**Progress:** \`${processed}/${membersToProcess.length}\` members checked (\`${modifiedCount}\` modified so far)`
            )
          );
          await interaction.editReply({ components: [progressContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        }
      }

      // 3. SUCCESS DISPLAY CONTAINER
      const successContainer = new ContainerBuilder();
      successContainer.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Mass Role Sync Complete\n` +
          `Successfully processed the role modification pipeline.\n\n` +
          `<:id_card:1515840433547116685> **Target Role:** ${targetRole}\n` +
          `<:staff:1535976101682090005> **Action Applied:** \`${action.toUpperCase()}\`\n` +
          `<:document:1515840428996562946> **Total Accounts Modified:** \`${modifiedCount}\``)
      );

      await interaction.editReply({
        components: [successContainer],
        flags: MessageFlags.IsComponentsV2
      });

      // 4. SEND UPDATE DIRECTLY TO BOT LOGS CHANNEL
      const logChannelId = '1459609026018152492';
      const logChannel = await interaction.client.channels.fetch(logChannelId).catch(() => null);

      if (logChannel) {
        const logContainer = new ContainerBuilder();
        logContainer.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### <:hazard:1516053028258451456> Auditing Log: Mass Role Action\n` +
            `<:staff:1535976101682090005> **Moderator:** ${interaction.user} (\`${interaction.user.id}\`)\n` +
            `<:members:1509563971190001764> **Role Target:** ${targetRole} (\`${targetRole.id}\`)\n` +
            `<:plane:1515840437091303557> **Operation:** \`ROLE_${action.toUpperCase()}_ALL\`\n` +
            `<:id_card:1515840433547116685> **Affected Profiles:** \`${modifiedCount}\` accounts updated.`)
        );

        await logChannel.send({
          components: [logContainer],
          flags: MessageFlags.IsComponentsV2
        });
      }

    } catch (err) {
      console.error('Error executing mass role command:', err);
      const errorContainer = new ContainerBuilder();
      errorContainer.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`<a:xmark:1482372774684000306> **Pipeline Failed:** An internal error interrupted the processing queue: \`${err.message}\``)
      );
      await interaction.editReply({ components: [errorContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    }
  }
};