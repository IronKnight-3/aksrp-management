const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, PermissionFlagsBits } = require('discord.js');
const botState = require('../utils/botState');
const { performLockdown } = require('./lockdown');
const { denyMissingRole } = require('../utils/permissions');

const RAID_MODE_ROLE_ID = '1482023429719724225';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('raid-mode')
    .setDescription('Manually control raid mode and server lockdown.')
    .addSubcommand(sub => sub.setName('enable').setDescription('Manually activate raid mode and lock the server.'))
    .addSubcommand(sub => sub.setName('disable').setDescription('Deactivate raid mode and unlock the server.'))
    .addSubcommand(sub => sub.setName('status').setDescription('View current raid mode status.'))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),

  async execute(interaction) {
    // Role lock check
    if (!interaction.member.roles.cache.has(RAID_MODE_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, RAID_MODE_ROLE_ID);
    }

    const sub = interaction.options.getSubcommand();

    if (sub === 'status') {
      const { active, since, triggeredBy, reason } = botState.raidMode;
      const container = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### <:hazard:1516053028258451456> Raid Mode Status`)
        )
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            active
              ? `> **Status:** Active\n> **Since:** <t:${Math.floor(since / 1000)}:R>\n> **Triggered By:** ${triggeredBy}\n> **Reason:** ${reason}`
              : `> **Status:** Inactive — normal operation`
          )
        );
      return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (sub === 'enable') {
      if (botState.raidMode.active) {
        return interaction.editReply({ content: 'Raid mode is already active.' });
      }

      botState.raidMode = {
        active: true,
        since: Date.now(),
        triggeredBy: interaction.user.toString(),
        reason: 'Manually activated by staff'
      };

      const result = await performLockdown(interaction.guild, 'lock').catch(err => ({ error: err.message }));

      const container = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <:hazard:1516053028258451456> Raid Mode Activated\n` +
            `${result.error ? `Lockdown failed: ${result.error}` : `Locked \`${result.modifiedCount}\` channels.`}\n\n` +
            `New joins with young/suspicious accounts will be auto-quarantined until you run \`/raid-mode disable\`.`
          )
        );
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    if (sub === 'disable') {
      if (!botState.raidMode.active) {
        return interaction.editReply({ content: 'Raid mode is not currently active.' });
      }

      botState.raidMode = { active: false, since: null, triggeredBy: null, reason: null };

      const result = await performLockdown(interaction.guild, 'unlock').catch(err => ({ error: err.message }));

      const container = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <a:checkmark:1482036290022015014> Raid Mode Deactivated\n` +
            `${result.error ? `Unlock failed: ${result.error}` : `Restored \`${result.modifiedCount}\` channels.`}\n\n` +
            `Normal join behavior has resumed.`
          )
        );
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }
  }
};