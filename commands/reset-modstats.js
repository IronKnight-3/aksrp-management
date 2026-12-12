const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const fs = require('fs');
const path = require('path');
const ModCase = require('../models/ModCase');
const AutomodCase = require('../models/AutomodCase');
const { denyMissingRole } = require('../utils/permissions');

const AUTHORIZED_ROLE = '1482145804440305785'; // Role that can use this command
const WARNINGS_FILE = path.join(__dirname, '..', 'warnings.json');
const { requestConfirmation } = require('../utils/confirm');

// Helper to build Components V2 containers
function buildContainer({ accentColor, title, body, fields = [], thumbnailUrl, footer }) {
  const container = new ContainerBuilder();

  // Title
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`### ${title}`)
  );

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false)
  );

  // Body
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(body)
  );

  // Fields (if any)
  if (fields.length > 0) {
    container.addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(fields.join('\n'))
    );
  }

  // Footer
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`-# ${footer}`)
  );

  return container;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('reset-modstats')
    .setDescription(' DANGER: Reset all moderation data for the server (authorized staff only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    try {
      // Check if user has the authorized role
      const member = await interaction.guild.members.fetch(interaction.user.id);
      if (!member.roles.cache.has(AUTHORIZED_ROLE) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, AUTHORIZED_ROLE);
      }

      // Defer the reply as this might take a moment
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      console.log(`<a:checkmark:1482036290022015014> Attempting moderation data reset by ${interaction.user.tag}...`);

      // Get a real per-action breakdown BEFORE wiping, so the confirmation
      // reports what was actually in the database instead of a static
      // hardcoded checkmark that's true no matter what.
      const [warnCount, timeoutCount, kickCount, banCount, banRequestCount] = await Promise.all([
        ModCase.countDocuments({ action: 'warn' }),
        ModCase.countDocuments({ action: 'timeout' }),
        ModCase.countDocuments({ action: 'kick' }),
        ModCase.countDocuments({ action: 'ban' }),
        ModCase.countDocuments({ action: 'ban-request' })
      ]);

      // Delete all ModCases from MongoDB
      const confirmed = await requestConfirmation(interaction, {
        title: 'Wipe All Moderation Data?',
        body: [
          `This permanently deletes **${warnCount + timeoutCount + kickCount + banCount + banRequestCount}** moderation case(s) and clears \`warnings.json\`. This cannot be undone.`,
          `<:dot:1515840430938259588> Warnings: \`${warnCount}\``,
          `<:dot:1515840430938259588> Timeouts: \`${timeoutCount}\``,
          `<:dot:1515840430938259588> Kicks: \`${kickCount}\``,
          `<:dot:1515840430938259588> Bans: \`${banCount}\``,
          `<:dot:1515840430938259588> Ban Requests: \`${banRequestCount}\``
        ].join('\n'),
        confirmLabel: 'Wipe Everything'
      });
      if (!confirmed) return;

      const deleteResult = await ModCase.deleteMany({});
      const casesDeleted = deleteResult.deletedCount;
      console.log(`<a:checkmark:1482036290022015014> Deleted ${casesDeleted} modcases from MongoDB`);

      // Also clear pending/resolved automod cases — these are moderation
      // data too, and a "reset everything" should leave nothing behind.
      const automodDeleteResult = await AutomodCase.deleteMany({});
      const automodCasesDeleted = automodDeleteResult.deletedCount;
      console.log(`<a:checkmark:1482036290022015014> Deleted ${automodCasesDeleted} automod cases from MongoDB`);

      // Clear warnings.json
      fs.writeFileSync(WARNINGS_FILE, JSON.stringify({}, null, 2), 'utf8');
      console.log(`<a:checkmark:1482036290022015014> Cleared warnings.json`);

      // Send confirmation — every line here reflects an actual count taken
      // right before deletion, not a static "always true" checkmark.
      const confirmContainer = buildContainer({
        accentColor: 0xFF0000,
        title: '<:hazard:1516053028258451456> Moderation Stats Reset',
        body: [
          `**Action:** All moderation data has been wiped`,
          `**Executor:** ${interaction.user} (\`${interaction.user.tag}\`)`,
          `**Total Mod Cases Deleted:** ${casesDeleted}`,
          `<:dot:1515840430938259588> Warnings: \`${warnCount}\``,
          `<:dot:1515840430938259588> Timeouts: \`${timeoutCount}\``,
          `<:dot:1515840430938259588> Kicks: \`${kickCount}\``,
          `<:dot:1515840430938259588> Bans: \`${banCount}\``,
          `<:dot:1515840430938259588> Ban Requests: \`${banRequestCount}\``,
          `**Automod Cases Deleted:** ${automodCasesDeleted}`,
          `**Local Warnings File:** Cleared`,
        ].join('\n'),
        footer: new Date().toUTCString(),
      });

      await interaction.editReply({
        components: [confirmContainer],
        flags: MessageFlags.IsComponentsV2,
      });

      console.log(`<a:checkmark:1482036290022015014> Moderation data reset completed by ${interaction.user.tag}`);
    } catch (err) {
      console.error('<a:xmark:1482372774684000306> Error resetting moderation stats:', err.message);
      await interaction.editReply({
        content: `<a:xmark:1482372774684000306> Error resetting moderation stats: ${err.message}`,
      }).catch(() => {});
    }
  },
};