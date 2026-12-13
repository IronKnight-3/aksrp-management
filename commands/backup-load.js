const {
  SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, PermissionFlagsBits,
  ApplicationCommandOptionType
} = require('discord.js');
const fs = require('fs');
const path = require('path');
const { BACKUPS_DIR } = require('../utils/backupSnapshot');
const { restoreSnapshot, validateSnapshot } = require('../utils/backupRestore');
const { requestConfirmation } = require('../utils/confirm');
const AutoBackupLog = require('../models/AutoBackupLog');

const filenamePattern = /^(?:auto|manual)-backup-\d+\.json$/i;
function listBackups() {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  return fs.readdirSync(BACKUPS_DIR)
    .filter(name => filenamePattern.test(name))
    .map(name => ({ name, mtime: fs.statSync(path.join(BACKUPS_DIR, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
}
function getBackupPath(name) {
  if (!filenamePattern.test(name) || path.basename(name) !== name) throw new Error('Select a valid saved backup.');
  const file = path.join(BACKUPS_DIR, name);
  if (!fs.existsSync(file)) throw new Error('That backup file is no longer available.');
  return file;
}
function reply(text) {
  return { components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))], flags: MessageFlags.IsComponentsV2 };
}
function backupOption(description) {
  return option => option.setName('backup').setDescription(description).setRequired(true).setAutocomplete(true);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('backup-load')
    .setDescription('Restore or delete a saved server backup (server owner only).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(sub => sub.setName('restore').setDescription('Replace the server with a saved backup after confirmation.').addStringOption(backupOption('Saved backup to restore')))
    .addSubcommand(sub => sub.setName('delete').setDescription('Delete one selected saved backup.').addStringOption(backupOption('Saved backup to delete'))),

  async autocomplete(interaction) {
    if (interaction.user.id !== interaction.guild.ownerId) return interaction.respond([]).catch(() => null);
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || '').toLowerCase();
    const choices = listBackups().filter(item => item.name.toLowerCase().includes(query)).slice(0, 25)
      .map(item => ({ name: `${item.name} (${new Date(item.mtime).toLocaleDateString()})`.slice(0, 100), value: item.name }));
    await interaction.respond(choices).catch(() => null);
  },

  async execute(interaction) {
    if (interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({ ...reply('Only the **server owner** can restore or delete a backup.'), flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const action = interaction.options.getSubcommand();
      const filename = interaction.options.getString('backup', true);
      const file = getBackupPath(filename);

      if (action === 'delete') {
        const confirmed = await requestConfirmation(interaction, {
          title: 'Delete this backup file?',
          body: `This permanently deletes **${filename}** from the bot's local backups/ folder. It does not restore or change the server.`,
          confirmLabel: 'Delete Backup'
        });
        if (!confirmed) return;
        fs.unlinkSync(file);
        await AutoBackupLog.deleteMany({ filename }).catch(err => console.error('Could not remove backup log record:', err));
        return interaction.editReply(reply(`Deleted **${filename}**.`));
      }

      const backup = JSON.parse(fs.readFileSync(file, 'utf8'));
      validateSnapshot(backup, interaction.guild.id);
      const confirmed = await requestConfirmation(interaction, {
        title: 'Replace the entire server from this backup?',
        body: `This will update saved roles, channels, permissions and server settings, restore member role assignments when possible, then delete roles and channels absent from **${filename}**. This is destructive and cannot be undone. Messages, active threads, and users who have left cannot be restored.`,
        confirmLabel: 'Replace Server'
      });
      if (!confirmed) return;

      await interaction.editReply(reply('Restoring server structure. This may take several minutes...'));
      const result = await restoreSnapshot(interaction.guild, backup);
      const warnings = result.warnings.length ? `\n\n**Could not fully restore:**\n${result.warnings.slice(0, 12).map(w => `• ${w}`).join('\n')}` : '';
      return interaction.editReply(reply(`### Backup restore finished\nRestored **${result.roles} roles**, **${result.channels} channels**, and processed **${result.members} member assignments** from ${filename}.${warnings}`));
    } catch (error) {
      console.error('Backup load execution fault:', error);
      return interaction.editReply(reply(`Backup operation failed: ${String(error.message).slice(0, 500)}`));
    }
  }
};
