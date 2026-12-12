const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder, SectionBuilder, ButtonBuilder, ButtonStyle, ActionRowBuilder, MessageFlags } = require('discord.js');

module.exports = async (client) => {
  const channel = await client.channels.fetch('1459609015381131437').catch(() => null);
  if (!channel) return console.log('Marketplace channel not found.');

  // Cleanup old panels
  const messages = await channel.messages.fetch({ limit: 10 }).catch(() => []);
  for (const msg of messages.values()) {
    if (msg.author.id === client.user.id && msg.components.length > 0) {
      await msg.delete().catch(() => null);
    }
  }

  const container = new ContainerBuilder()
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1576955768349925396/Arkansas_Banner1.png?ex=6b0ece01&is=6b0d7c81&hm=8a4e5ec8bd3dd7f2d58f2580a7c5bf200af7d877d051a15d128ad44bc650d67b')))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `##  <:Arkansas_Logo:1576645425304183095>  AKSRP Marketplace \n> Hello, thank you for looking to buy one of our Paid advertisement or premium packages, below you will find more information about each gamepass and pricing.\n**Guidelines:**\nAll items bought are non refundable, your Advertisement may not violate Discords Terms of Service, and Tax is already included in every payment. You must also immideantly claim the bought asset once bought otherwise it will not work later on.  `
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## Paid Advertisements: `))
    
    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**No Ping paid advertisement.**\nIf you buy this advertisement, your Ad will be sent in the <#1526591478841737296> without any ping. `))
      .setButtonAccessory(new ButtonBuilder().setLabel('Buy here').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/game-pass/1900140583/No-ping-paid-ad'))
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    
    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`** @here Ping paid advertisement.**\nIf you buy this advertisement, your Ad will be sent to the <#1526591478841737296> channel with an @here ping. `))
      .setButtonAccessory(new ButtonBuilder().setLabel('Buy here').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/game-pass/1899559532/here-payment'))
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))

    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**@everyone Ping paid advertisement.**\nIf you buy this advertisement, your Ad will be sent in the  <#1526591478841737296> channel with an @everyone ping. `))
      .setButtonAccessory(new ButtonBuilder().setLabel('Buy here').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/game-pass/1900255554/Everyone-Ping-Advertisement'))
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))

    .addSectionComponents(new SectionBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(`**Sponsored Giveaway paid advertisement**\nIf you buy this advertisement, your server will be sent with a giveaway in the  <#1526591478841737296>, you will have to pay for the giveaway out of your pocket afterwards, and this also includes an @everyone ping. `))
      .setButtonAccessory(new ButtonBuilder().setLabel('Buy here').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/game-pass/1899127503/SPGW-Payment'))
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))

    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## AKSRP Plus & Premium\nIn addition to our Paid Advertisements we also offer <@&1459609014840328385> and <@&1459609014840328386>, **AKSRP Plus** comes with Image permissions in the general chat, and VIP giveaways. **AKSRP Premium** comes with the features from AKSRP Plus and discounts on the paid advertisement store and give permissions in the general chat.`
    ))
    .addActionRowComponents(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('AKSRP Plus').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/game-pass/1899247606/AKSRP-Plus'),
      new ButtonBuilder().setLabel('AKSRP Premium').setStyle(ButtonStyle.Link).setURL('https://www.roblox.com/game-pass/1899571639/AKSRP-Premium'),
      new ButtonBuilder().setCustomId('mp_claim').setLabel('Claim your asset').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('mp_queue').setLabel('View queue').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1509564951487057970', name: 'internet' })
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0ec443&is=6b0d72c3&hm=86a7ba365bd356c01aff7498e8b662577a31c086ece15409fad7fb7d90a8d1a2')));

  // FIXED: Added allowedMentions to stop the role pings
  await channel.send({ 
    components: [container], 
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] } 
  });
  
  console.log('Marketplace panel deployed.');
};