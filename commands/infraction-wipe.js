const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const StaffInfraction = require('../models/StaffInfraction');
const ShiftQuotaInfractionLog = require('../models/ShiftQuotaInfractionLog');
const InfractionCounter = require('../models/InfractionCounter'); // <-- Ensure this matches your model name

module.exports = {
  data: new SlashCommandBuilder()
    .setName('infraction-wipe')
    .setDescription('Permanently delete ALL staff infraction data from the database.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    if (interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({
        content: '<a:xmark:1482372774684000306> Only the **Server Owner** can use this command.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const count = await StaffInfraction.countDocuments({ guildId: interaction.guild.id });
    
    // Delete all infractions and quota logs for this server
    await StaffInfraction.deleteMany({ guildId: interaction.guild.id });
    await ShiftQuotaInfractionLog.deleteMany({ guildId: interaction.guild.id });
    
    // Reset the counter back to 0
    await InfractionCounter.deleteOne({ guildId: interaction.guild.id });

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### <a:checkmark:1482036290022015014> Infractions Wiped\n` +
          `Successfully deleted **${count}** staff infraction records, all related quota logs, and **reset the case counter back to 1**.\n` +
          `-# This action cannot be undone.`
        )
      );

    return interaction.editReply({
      components: [container],
      flags: MessageFlags.IsComponentsV2
    });
  }
};