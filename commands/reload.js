const {
  SlashCommandBuilder, PermissionFlagsBits, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const { denyMissingRole } = require('../utils/permissions');

const ALLOWED_ROLE_IDS = ['1482023429719724225'];
const SHUTDOWN_DELAY_SECONDS = 3; // gives staff visible confirmation before the process actually exits

// Survives the restart on disk (in-memory state doesn't) — index.js's ready
// handler checks for this file and edits the original reload message once
// the bot is back online, then deletes the file.
const RELOAD_STATE_FILE = path.join(__dirname, '..', 'reload-state.json');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('reload')
    .setDescription('Cleanly restarts the bot process to apply file updates.'),

  async execute(interaction) {
    // Authorized Role IDs check — unchanged core permission logic
    const memberRoles = interaction.member.roles.cache;
    const hasPermission = ALLOWED_ROLE_IDS.some(roleId => memberRoles.has(roleId))
      || interaction.member.permissions.has(PermissionFlagsBits.Administrator)
      || interaction.user.id === interaction.guild.ownerId;

    if (!hasPermission) {
      return denyMissingRole(interaction, ALLOWED_ROLE_IDS, 'or the Administrator permission');
    }

    const issuedUnix = Math.floor(Date.now() / 1000);

    const buildStatusContainer = (statusLine, accentColor) => new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <a:loading:1515849182207017020> System Reload`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Cleanly restarting the application to apply pending file updates.`)
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Issued By:** ${interaction.user.toString()}\n` +
          `> **Issued At:** <t:${issuedUnix}:T> (<t:${issuedUnix}:R>)\n` +
          `> **Estimated Downtime:** ~1-2 minutes`
        )
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(statusLine)
      );

    // Initial state
    await interaction.reply({
      components: [buildStatusContainer('**Status:** Preparing shutdown sequence...', 0xE67E22)],
      flags: MessageFlags.IsComponentsV2
    });

    console.log(`Restart command issued by ${interaction.user.tag}. Shutting down safely...`);

    // Persist enough to find + edit this exact message once the bot is back
    // online. This has to go to disk (not memory) since the process that
    // reads it back is a fresh one after the restart.
    try {
      const replyMessage = await interaction.fetchReply();
      fs.writeFileSync(RELOAD_STATE_FILE, JSON.stringify({
        channelId: interaction.channelId,
        messageId: replyMessage.id,
        executorId: interaction.user.id,
        issuedUnix
      }));
    } catch (err) {
      console.error('Failed to persist reload state for the post-restart sweep:', err);
    }

    // Visible live countdown, updated once per second, instead of a single
    // static message — makes it clear the shutdown is genuinely in progress.
    for (let remaining = SHUTDOWN_DELAY_SECONDS; remaining > 0; remaining--) {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const isFinal = remaining === 1;
      const statusLine = isFinal
        ? `**Status:** Shutting down now.`
        : `**Status:** Shutting down in \`${remaining - 1}\` second${remaining - 1 === 1 ? '' : 's'}...`;

      await interaction.editReply({
        components: [buildStatusContainer(statusLine, isFinal ? 0xED4245 : 0xE67E22)],
        flags: MessageFlags.IsComponentsV2
      }).catch(() => null);
    }

    // Safely exit and let Wispbyte handle the process boot-back
    try {
      await interaction.client.destroy();
      process.exit(0);
    } catch (err) {
      console.error('Error during clean shutdown sequence:', err);
      process.exit(1);
    }
  }
};