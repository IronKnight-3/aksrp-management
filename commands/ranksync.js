const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const rankSync = require('../utils/rankSync');
const { denyMissingRole } = require('../utils/permissions');

const MANAGER_ROLE_ID = '1482023429719724225';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ranksync')
    .setDescription('Manually run the ER:LC mod/admin rank sync against current Discord roles.'),

  async execute(interaction) {
    if (!interaction.member.roles.cache.has(MANAGER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MANAGER_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const result = await rankSync.runFullSync(interaction.guild, { manual: true });

    if (!result.ok) {
      return interaction.editReply({
        components: [new ContainerBuilder().addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Rank Sync Failed\n> ${result.error}`)
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    const container = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### <a:checkmark:1482036290022015014> Rank Sync Complete\n` +
        `> **Granted:** ${result.granted}\n` +
        `> **Revoked:** ${result.revoked}\n` +
        `> **Failed:** ${result.failed}` +
        (result.skippedOffline > 0 ? `\n> **Skipped (server offline):** ${result.skippedOffline}` : '') +
        (result.skippedRateLimited > 0 ? `\n> **Skipped (rate limit cooldown):** ${result.skippedRateLimited}` : '') +
        (result.skippedUnlinked > 0 ? `\n> **Skipped (unlinked Roblox):** ${result.skippedUnlinked}` : '') +
        `\n\n-# Manual sync waits 20 seconds between ER:LC role commands. Check console output for the full grant/revoke log.`
      ));

    return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
  }
};
