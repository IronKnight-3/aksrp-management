const { SlashCommandBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder } = require('discord.js');
const crypto = require('crypto');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('roleplay')
    .setDescription('Manage roleplay sessions.')
    .addSubcommand(sub => sub
      .setName('log')
      .setDescription('Log a new roleplay session.')
      .addStringOption(o => o.setName('users').setDescription('Roblox usernames of participants (separated by commas)').setRequired(true))
      .addStringOption(o => o.setName('rp').setDescription('Type of roleplay').setRequired(true)
        .addChoices(
          { name: 'Kidnapping', value: 'Kidnapping' },
          { name: 'Major Shootout', value: 'Major Shootout' },
          { name: 'Bank Robbery', value: 'Bank Robbery' },
          { name: 'Jeweler Robbery', value: 'Jeweler Robbery' },
          { name: 'Major Scene', value: 'Major Scene' }
        ))
      .addStringOption(o => o.setName('duration').setDescription('Duration of the roleplay').setRequired(true)
        .addChoices(
          { name: '15 Minutes', value: '15' },
          { name: '30 Minutes', value: '30' },
          { name: '45 Minutes', value: '45' },
          { name: '1 Hour', value: '60' }
        ))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();
    if (sub !== 'log') return;

    const users = interaction.options.getString('users');
    const rp = interaction.options.getString('rp');
    const duration = interaction.options.getString('duration');

    // Generate a unique ID to store the data safely without hitting Modal ID length limits
    const logId = crypto.randomBytes(8).toString('hex');
    if (!interaction.client.pendingRpLogs) interaction.client.pendingRpLogs = new Map();
    interaction.client.pendingRpLogs.set(logId, { users, rp, duration });

    const modal = new ModalBuilder()
      .setCustomId(`roleplay_log_modal_${logId}`)
      .setTitle(`Log RP: ${rp}`)
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('location')
            .setLabel('Location (Postal Code or Address)')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setPlaceholder('e.g., Postal 402, near the Fire Station')
        )
      );

    // If it's a Major Scene, ask for details
    if (rp === 'Major Scene') {
      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('details')
            .setLabel('Scene Details')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setPlaceholder('Describe the major scene...')
        )
      );
    }

    return interaction.showModal(modal);
  }
};