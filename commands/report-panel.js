const { 
  SlashCommandBuilder, 
  MessageFlags, 
  ContainerBuilder, 
  TextDisplayBuilder, 
  ActionRowBuilder, 
  ButtonBuilder, 
  ButtonStyle, 
  MediaGalleryBuilder, 
  MediaGalleryItemBuilder, 
  SeparatorBuilder, 
  SeparatorSpacingSize,
  PermissionFlagsBits
} = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('report-panel')
    .setDescription('Deploys the Player Report panel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator),

  async execute(interaction) {
    // STRICT CHECK: Only the Server Owner can run this
    if (interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({ 
        content: '<a:xmark:1482372774684000306> Only the **Server Owner** can deploy the report panel.', 
        flags: MessageFlags.Ephemeral 
      });
    }

    const container = new ContainerBuilder()
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1579513889849221170/Arkansas_Banner11.png?ex=6b181c71&is=6b16caf1&hm=ed872ce1880381daf6b19b5effff6acc8c2d61e9f5de4846a15e6327cbcd97f7')))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `##  <:Arkansas_Logo:1576645425304183095>  AKSRP Player report\n` +
        `> Thank you for reaching out to our Staff team to report a player, we apologize if you have to use this and our staff couldn't get to you in time but assure you we will review your case. \n` +
        `Please fill out all the information when clicking the button below and then press submit. \n`
      ))
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('report_submit').setLabel('Submit report').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1509567078250582056', name: 'shield' })
      ))
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b17fec3&is=6b16ad43&hm=509c5b94e9fedb98c6a34a648821522d8616432d3594c51fc35b3616a5960dc7')));

    await interaction.channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
    return interaction.reply({ content: '<a:checkmark:1482036290022015014> Panel deployed successfully.', flags: MessageFlags.Ephemeral });
  }
};