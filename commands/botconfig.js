const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, ActivityType } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const botState = require('../utils/botState');

// Strict Single-Role Enforcement Variable
const MANAGER_ROLE_ID = '1482023429719724225';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('botconfig')
    .setDescription('Update profile configuration details for the application instance.')
    .addSubcommand(subcmd =>
      subcmd.setName('status')
        .setDescription('Set the bot activity status message.')
        .addStringOption(opt =>
          opt.setName('type')
            .setDescription('The type of status presence')
            .setRequired(true)
            .addChoices(
              { name: 'Playing', value: 'playing' },
              { name: 'Watching', value: 'watching' },
              { name: 'Listening', value: 'listening' },
              { name: 'Competing', value: 'competing' },
              { name: 'Resume Automatic Rotation', value: 'rotating' }
            ))
        .addStringOption(opt => opt.setName('text').setDescription('The status text display content (ignored for Resume Automatic Rotation)').setRequired(false)))
    .addSubcommand(subcmd =>
      subcmd.setName('identity')
        .setDescription('Modify the server specific nickname or local metadata details.')
        .addStringOption(opt => opt.setName('nickname').setDescription('New server nickname (Leave blank to reset)').setRequired(false))),
  async execute(interaction) {
    // Restrict usage exclusively to the designated Manager role
    if (!interaction.member.roles.cache.has(MANAGER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MANAGER_ROLE_ID);
    }

    // Acknowledge IMMEDIATELY: Discord kills the interaction token after
    // 3s (10062 Unknown interaction). The identity branch awaits a REST
    // call (setNickname) before replying — on a slow/flaky network that
    // reply lands after expiry. Deferring first buys unlimited time;
    // everything below edits this deferred reply instead of replying.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const subcommand = interaction.options.getSubcommand();
    const container = new ContainerBuilder();

    if (subcommand === 'status') {
      const typeStr = interaction.options.getString('type');
      const text = interaction.options.getString('text');

      if (typeStr === 'rotating') {
        botState.rotatingPresenceEnabled = true;
        container.addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### Presence Configuration Updated\nAutomatic status rotation resumed — it'll pick up on its next 5-minute cycle.`)
        );
        return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
      }

      if (!text) {
        return interaction.editReply({ content: 'You need to provide status text for this activity type.' });
      }

      let activityType = ActivityType.Playing;
      if (typeStr === 'watching') activityType = ActivityType.Watching;
      if (typeStr === 'listening') activityType = ActivityType.Listening;
      if (typeStr === 'competing') activityType = ActivityType.Competing;

      // A manual status should stick until staff explicitly resume rotation
      // — otherwise the automatic 5-minute rotation would silently
      // overwrite it on its next tick.
      botState.rotatingPresenceEnabled = false;
      interaction.client.user.setActivity(text, { type: activityType });

      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### Presence Configuration Updated\nBot activity presence shifted to match new global configuration details.\n\n**Activity Type:** \`${typeStr.toUpperCase()}\`\n**Status Text:** *${text}*\n-# Automatic rotation is now paused. Use \`/botconfig status type:Resume Automatic Rotation\` to turn it back on.`)
      );
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    if (subcommand === 'identity') {
      const nickname = interaction.options.getString('nickname') || null;

      await interaction.guild.members.me.setNickname(nickname, `Config changed by ${interaction.user.tag}`).catch(() => null);

      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### Identity Profile Reconfigured\nServer contextual metadata attributes have been synchronized.\n\n**New Nickname:** \`${nickname || 'Reset to Default Name'}\``)
      );
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }
  }
};