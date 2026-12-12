const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { denyNotOwner } = require('../utils/permissions');
const { requestConfirmation } = require('../utils/confirm');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('shutdown')
    .setDescription('Completely terminates the application process (Owner Only)'),

  async execute(interaction) {
    const OWNER_ID = '1173697225914859642'; 

    // 1. STRICT OWNER VERIFICATION LOCK
    if (interaction.user.id !== OWNER_ID) {
      return denyNotOwner(interaction);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const confirmed = await requestConfirmation(interaction, {
      title: 'Shut Down The Bot?',
      body: 'This terminates the process entirely. It will **not** come back online on its own — you\'ll need to restart it manually from your hosting panel.',
      confirmLabel: 'Shut Down'
    });
    if (!confirmed) return;

    // 2. DISCONNECTING STATE CONTAINER
    const shutdownContainer = new ContainerBuilder();
    shutdownContainer.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`**Powering Down Application Systems...**\n` +
        `Process termination signal sent by Owner. Gateway links severed.\n` +
        `*Note: The bot must be restarted manually from your hosting panel to bring it back online.*`)
    );

    await interaction.editReply({
      components: [shutdownContainer],
      flags: MessageFlags.IsComponentsV2
    });

    console.log(`Critical: Shutdown command executed by Owner (${interaction.user.tag}). Severing gateway connection layers.`);

    // 3. Destroy gateway links cleanly and idle the runtime loop indefinitely
    setTimeout(async () => {
      try {
        // Sever connection loops completely with Discord WebSocket
        await interaction.client.destroy();
        console.log('Gateway connection destroyed successfully. Bot is now dark on Discord.');
        
        // Wipe all active interval sweeps from index.js (like your giveaway timers) to stall CPU completely
        const highestId = setInterval(() => {}, 1000);
        for (let i = 0; i <= highestId; i++) {
          clearInterval(i);
        }
        
      } catch (err) {
        console.error('Exception encountered during forced shutdown sequence:', err);
      }
    }, 1000);
  }
};