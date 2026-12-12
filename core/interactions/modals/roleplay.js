const { 
  MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MediaGalleryBuilder, MediaGalleryItemBuilder // <-- ADDED FOR BANNER
} = require('discord.js');
const erlc = require('../../../utils/erlc');

const RP_LOG_CHANNEL_ID = '1482134771990528210';
const BOTTOM_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b17fec3&is=6b16ad43&hm=509c5b94e9fedb98c6a34a648821522d8616432d3594c51fc35b3616a5960dc7';

module.exports = [
  {
    match: i => i.customId.startsWith('roleplay_log_modal_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const logId = interaction.customId.replace('roleplay_log_modal_', '');
      const pendingData = interaction.client.pendingRpLogs?.get(logId);

      if (!pendingData) {
        return interaction.editReply({ content: '<a:xmark:1482372774684000306> This roleplay data expired or was lost. Please run the command again.' });
      }

      // Clean up memory
      interaction.client.pendingRpLogs.delete(logId);

      const { users, rp, duration } = pendingData;
      const location = interaction.fields.getTextInputValue('location');
      
      let details = null;
      try {
        details = interaction.fields.getTextInputValue('details');
      } catch { /* Not a major scene */ }

      const usersList = users.split(',').map(u => u.trim()).filter(Boolean);
      const usersMention = usersList.map(u => `\`${u}\``).join(', ');

      const logChannel = await interaction.client.channels.fetch(RP_LOG_CHANNEL_ID).catch(() => null);
      if (!logChannel) {
        return interaction.editReply({ content: '<a:xmark:1482372774684000306> Could not find the RP log channel. Please contact an admin.' });
      }

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `## <:directive:1516048006699548794> Roleplay Started: ${rp}`
        ))
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `> **Staff:** <@${interaction.user.id}>\n` +
          `> **Participants:** ${usersMention}\n` +
          `> **Location:** ${location}\n` +
          `> **Duration:** ${duration} minutes\n` +
          (details ? `> **Details:** ${details}\n` : '') +
          `\n-# The bot will automatically PM the participants in-game when their time is up.`
        ))
        // ADDED BANNER TO BOTTOM
        .addMediaGalleryComponents(
          new MediaGalleryBuilder().addItems(
            new MediaGalleryItemBuilder().setURL(BOTTOM_BANNER_URL)
          )
        );

      await logChannel.send({ components: [container], flags: MessageFlags.IsComponentsV2 });

      // Start the timer for in-game PMs
      const durationMin = parseInt(duration, 10);
      setTimeout(async () => {
        for (const username of usersList) {
          if (!username) continue;
          await erlc.sendCommand(interaction.guild.id, `:pm ${username} Your roleplay time (${rp}) is up. Please request another RP with staff if you wish to continue.`).catch(() => null);
        }
      }, durationMin * 60 * 1000);

      return interaction.editReply({ content: `<a:checkmark:1482036290022015014> **Roleplay Logged**\nThe session has been logged in <#${RP_LOG_CHANNEL_ID}>. The bot will PM the users in-game in ${duration} minutes.` });
    }
  }
];