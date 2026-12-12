const { 
  SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, 
  ButtonBuilder, ButtonStyle, MessageFlags 
} = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const ActivityCheck = require('../models/ActivityCheck');
const { denyMissingRole } = require('../utils/permissions');

// Updated to accept an expectedCount parameter for the layout display
function buildCheckContainer(roleId, durationHours, participantCount, expiresAt, ended = false, initiatorId = null, row = null, expectedCount = 0) {
  const container = new ContainerBuilder()
    ;

  const timestamp = Math.floor(expiresAt.getTime() / 1000);

  let content;

  if (ended) {
    content =
      `# <:hazard:1516053028258451456> Activity Check Concluded\n` +
      `-# CC: <@&${roleId}>\n\n` +
      `This activity check has officially closed. Thank you to everyone who confirmed their presence.\n` +
      `> * **Role:** <@&${roleId}>\n` +
      `> * **Final Submissions:** \`${participantCount}\` / \`${expectedCount}\` verified\n` +
      (initiatorId ? `> * **Initiator:** <@${initiatorId}>\n` : ``) +
      `\n-# Results have been logged and sent to the initiator.`;
  } else {
    content =
      `# <:hazard:1516053028258451456> Activity Check\n` +
      `-# CC: <@&${roleId}>\n\n` +
      `${initiatorId ? `<@${initiatorId}>` : 'A staff member'} has initiated an activity check. React below to confirm presence.\n` +
      `> * <:clock_var_2:1515840425628270653> **Duration:** \`${durationHours} Hours\` (ends <t:${timestamp}:R>)\n` +
      `> * <:members:1509563971190001764> **Role:** <@&${roleId}>\n` +
      `> * **Expected Submissions:** \`${expectedCount}\` \n` + // Added field here
      (initiatorId ? `> * <:staff:1535976101682090005> **Initiator:** <@${initiatorId}>\n` : ``) +
      `\n-# Failure to react can lead to moderation action being taken against you.`;
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(content)
  );

  if (row) {
    container.addActionRowComponents(row);
  }

  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('activity-check')
    .setDescription('Starts an automated activity registration check for a specific role')
    .addRoleOption(option => 
      option.setName('role').setDescription('The target role required to respond').setRequired(true))
    .addIntegerOption(option => 
      option.setName('duration').setDescription('The time duration for this check in hours').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  async execute(interaction) {
    // --- ROLE HIERARCHY CHECK ---
    const requiredRoleId = '1482035269480747250';
    const requiredRole = interaction.guild.roles.cache.get(requiredRoleId);

    if (!requiredRole) {
      return interaction.reply({
        content: 'Error: The required role for this command could not be found in the server.',
        flags: MessageFlags.Ephemeral
      });
    }

    const hasAccess = interaction.member.roles.cache.some(role => role.position >= requiredRole.position) || interaction.user.id === interaction.guild.ownerId;
    
    if (!hasAccess) {
      return denyMissingRole(interaction, requiredRoleId);
    }
    // ----------------------------

    const role = interaction.options.getRole('role');
    const durationHours = interaction.options.getInteger('duration');
    
    const expiresAt = new Date();
    expiresAt.setHours(expiresAt.getHours() + durationHours);

    // Fetch members to ensure the internal collection cache size matches reality perfectly
    await interaction.guild.members.fetch().catch(() => null);
    const expectedCount = role.members.size;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('activity_react')
        .setLabel('Confirm Presence')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('activity_view')
        .setLabel('View Count')
        .setStyle(ButtonStyle.Secondary)
    );

    const container = buildCheckContainer(role.id, durationHours, 0, expiresAt, false, interaction.user.id, row, expectedCount);

    try {
      const pingMessage = await interaction.channel.send({
        content: `<@&${role.id}>`,
        allowedMentions: { parse: ['roles'] }
      });
      await pingMessage.delete().catch(() => null);
    } catch (pingErr) {
      console.warn('Ghost ping pipeline encountered an issue:', pingErr);
    }

    const message = await interaction.channel.send({
      components: [container.toJSON()],
      flags: MessageFlags.IsComponentsV2
    });

    await interaction.reply({
      content: 'Activity check successfully posted with automated background ping alerts.',
      flags: MessageFlags.Ephemeral
    });

    await ActivityCheck.create({
      messageId: message.id,
      channelId: interaction.channelId,
      guildId: interaction.guildId,
      roleId: role.id,
      initiatorId: interaction.user.id,
      durationHours,
      expiresAt,
      participants: [],
      ended: false
    });
  },

  initChecker(client) {
    setInterval(async () => {
      try {
        const activeChecks = await ActivityCheck.find({ ended: false, expiresAt: { $lte: new Date() } });

        for (const check of activeChecks) {
          check.ended = true;
          await check.save();

          const guild = await client.guilds.fetch(check.guildId).catch(() => null);
          if (!guild) continue;

          // Fetch guild roles/members to pass down expected totals during closing updates
          await guild.members.fetch().catch(() => null);
          const targetRole = await guild.roles.fetch(check.roleId).catch(() => null);
          const cleanRoleName = targetRole ? targetRole.name : 'Unknown Role';
          const expectedCount = targetRole ? targetRole.members.size : 0;

          const messageJumpLink = `https://discord.com/channels/${check.guildId}/${check.channelId}/${check.messageId}`;
          const channel = await guild.channels.fetch(check.channelId).catch(() => null);

          if (channel) {
            const msg = await channel.messages.fetch(check.messageId).catch(() => null);
            if (msg) {
              const updatedContainer = buildCheckContainer(
                check.roleId,
                check.durationHours,
                check.participants.length,
                check.expiresAt,
                true,
                check.initiatorId,
                null,
                expectedCount
              );
              await msg.edit({
                components: [updatedContainer.toJSON()],
                flags: MessageFlags.IsComponentsV2
              }).catch(() => null);
            }
          }

          const initiator = await client.users.fetch(check.initiatorId).catch(() => null);
          if (initiator) {
            const formatParticipantsList = check.participants.length > 0 
              ? check.participants.map((id, index) => `${index + 1}. <@${id}> (\`${id}\`)`).join('\n')
              : '*No participants checked in during this cycle.*';

            const dmContainer = new ContainerBuilder()
              .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  `### <:staff:1535976101682090005> Activity Check Results\n` +
                  `The verification period you scheduled for **@${cleanRoleName}** has closed.\n\n` +
                  `* **Total Submissions Captured:** \`${check.participants.length}\` / \`${expectedCount}\` users.\n` +
                  `* **Original Post Link:** [Jump to Activity Check](${messageJumpLink})\n\n` +
                  `**Verified Accounts List:**\n${formatParticipantsList}`
                )
              );

            await initiator.send({
              components: [dmContainer.toJSON()],
              flags: MessageFlags.IsComponentsV2
            }).catch(() => console.warn(`Could not DM activity results to initiator: ${check.initiatorId}`));
          }
        }
      } catch (err) {
        console.error('Error handling automated activity check cycle background loops:', err);
      }
    }, 30000); 
  }
};