const { MessageFlags, ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, SeparatorBuilder, SeparatorSpacingSize, ChannelType, PermissionFlagsBits } = require('discord.js');
const MarketplaceAd = require('../../../models/MarketplaceAd');
const PremiumVC = require('../../../models/PremiumVC');
const { TIERS, checkVcNameSafety } = require('../../../utils/marketplace');

const PREMIUM_ROLE_ID = '1459609014840328386';
const PREMIUM_CATEGORY_ID = '1459609016043835409';

function ephemeralEmbed(text, isError = false) {
  return {
    components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${isError ? '<a:xmark:1482372774684000306> ' : '<a:checkmark:1482036290022015014> '}${text}`))],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

module.exports = [
  {
    match: i => i.customId.startsWith('mp_dm_submit_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      
      const gpId = interaction.customId.split('_')[3];
      const adText = interaction.fields.getTextInputValue('ad_content').trim();
      
      let giveawayPrize = null;
      if (gpId === '1899127503') {
        giveawayPrize = interaction.fields.getTextInputValue('giveaway_prize').trim();
      }

      const pendingAd = await MarketplaceAd.findOne({ userId: interaction.user.id, status: 'awaiting_dm', gamepassId: gpId });
      if (pendingAd && !pendingAd.guildId) { pendingAd.guildId = interaction.guildId || process.env.GUILD_ID || '1459609014475166024'; }
      if (!pendingAd) {
        return interaction.editReply(ephemeralEmbed('We could not find your pending claim, or you have already submitted it.', true));
      }

      // Check Priority Status
      if (!pendingAd.guildId) pendingAd.guildId = interaction.guildId || process.env.GUILD_ID || '1459609014475166024';
      const guild = await interaction.client.guilds.fetch(pendingAd.guildId).catch(() => null);
      const member = guild ? await guild.members.fetch(interaction.user.id).catch(() => null) : null;
      const hasPriority = member ? (member.roles.cache.has(PREMIUM_ROLE_ID) || !!member.premiumSinceTimestamp) : false;

      pendingAd.adContent = adText;
      pendingAd.giveawayPrize = giveawayPrize;
      pendingAd.priority = hasPriority;
      pendingAd.status = 'pending_review';
      await pendingAd.save();

      try {
        const disabledRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('disabled').setLabel(`Claimed ${TIERS[gpId].name}`).setStyle(ButtonStyle.Secondary).setDisabled(true)
        );
        const oldContainer = interaction.message.components[0].toJSON();
        oldContainer.components = oldContainer.components.filter(c => c.type !== 1);
        oldContainer.components.push(disabledRow.toJSON());
        await interaction.message.edit({ components: [oldContainer], flags: MessageFlags.IsComponentsV2 });
      } catch (e) { }

      const tierName = TIERS[gpId]?.name || 'Unknown Tier';

      const logChannel = await interaction.client.channels.fetch('1459609025783136397').catch(() => null);
      if (logChannel) {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <:hazard:1516053028258451456> Marketplace Ad Review`))
          .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `> **User:** <@${interaction.user.id}> (\`${interaction.user.id}\`)\n` +
            `> **Roblox Account:** [\`${pendingAd.robloxId}\`](https://www.roblox.com/users/${pendingAd.robloxId}/profile)\n` +
            `> **Ad Type:** ${tierName}\n` +
            `> **Priority Queue:** ${hasPriority ? '**Yes (Booster/Premium)**' : 'No'}\n` +
            (giveawayPrize ? `> **Giveaway Prize:** ${giveawayPrize}\n` : '') +
            `\n**Ad Content:**\n\`\`\`\n${adText}\n\`\`\``
          ))
          .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
          .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mp_approve_${pendingAd._id}`).setLabel('Approve Ad').setStyle(ButtonStyle.Success),
            new ButtonBuilder().setCustomId(`mp_deny_${pendingAd._id}`).setLabel('Deny Ad').setStyle(ButtonStyle.Danger)
          ));

        const msg = await logChannel.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
        if (msg) {
          pendingAd.logMessageId = msg.id;
          await pendingAd.save();
        }
      }

      return interaction.editReply(ephemeralEmbed('Ad Submitted! Your advertisement has been sent to our staff team for review.'));
    }
  },
  {
    match: i => i.customId.startsWith('mp_deny_modal_'),
    async handle(interaction) {
      await interaction.deferUpdate();
      
      const adId = interaction.customId.replace('mp_deny_modal_', '');
      const reason = interaction.fields.getTextInputValue('deny_reason').trim();
      const ad = await MarketplaceAd.findById(adId);
      
      if (!ad || ad.status !== 'pending_review') {
        return interaction.followUp(ephemeralEmbed('This ad has already been processed.', true));
      }

      ad.status = 'denied';
      ad.denyReason = reason;
      await ad.save();

      const logChannel = await interaction.client.channels.fetch('1459609025783136397').catch(() => null);
      if (logChannel && ad.logMessageId) {
        const msg = await logChannel.messages.fetch(ad.logMessageId).catch(() => null);
        if (msg) {
          const container = new ContainerBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <a:xmark:1482372774684000306> Ad Denied`))
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(
              `Denied by <@${interaction.user.id}>.\n\n> **Reason:** ${reason}\n> **User:** <@${ad.userId}>`
            ));
          await msg.edit({ components: [container] }).catch(() => null);
        }
      }

      const user = await interaction.client.users.fetch(ad.userId).catch(() => null);
      if (user) {
        const dmContainer = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `<a:xmark:1482372774684000306> **Advertisement Denied**\n` +
            `Your advertisement for the **${TIERS[ad.gamepassId]?.name || 'Ad'}** was denied by staff.\n\n` +
            `> **Reason:** ${reason}\n\n` +
            `You can edit your ad and resubmit it by clicking the button below.`
          ))
          .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mp_dm_resubmit_${ad.guildId}_${ad.gamepassId}_${ad._id}`).setLabel('Resubmit Ad').setStyle(ButtonStyle.Primary)
          ));
        await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
    }
  },
  {
    match: i => i.customId.startsWith('mp_vc_name_modal_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      
      const guildId = interaction.customId.split('_')[4] || process.env.GUILD_ID; 
      const vcName = interaction.fields.getTextInputValue('vc_name').trim();
      
      const isSafe = await checkVcNameSafety(vcName);
      if (!isSafe) {
        const failContainer = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `<a:xmark:1482372774684000306> **Invalid Name**\nThe name you provided was flagged by our moderation AI for violating server rules. Please try again with a different name.`
          ))
          .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mp_vc_setup_${guildId}`).setLabel('Try Again').setStyle(ButtonStyle.Primary)
          ));
        return interaction.editReply({ components: [failContainer], flags: MessageFlags.IsComponentsV2 });
      }

      const existingVC = await PremiumVC.findOne({ guildId: guildId, userId: interaction.user.id });
      if (existingVC) {
        return interaction.editReply(ephemeralEmbed('You already have a Premium/Booster VC set up.', true));
      }

      const guild = await interaction.client.guilds.fetch(guildId).catch(() => null);
      if (!guild) return interaction.editReply(ephemeralEmbed('Could not find the server.', true));

      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member || (!member.roles.cache.has(PREMIUM_ROLE_ID) && !member.premiumSinceTimestamp)) {
        return interaction.editReply(ephemeralEmbed('You no longer have the AKSRP Premium role or an active Server Boost.', true));
      }

      const newVC = await guild.channels.create({
        name: vcName,
        type: ChannelType.GuildVoice,
        parent: PREMIUM_CATEGORY_ID,
        permissionOverwrites: [
          { id: guild.id, deny: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect] },
          { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels] },
          { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.Connect, PermissionFlagsBits.ManageChannels] }
        ]
      }).catch(() => null);

      if (!newVC) {
        return interaction.editReply(ephemeralEmbed('Failed to create your VC. Please contact staff.', true));
      }

      await PremiumVC.create({ guildId: guild.id, userId: interaction.user.id, channelId: newVC.id });

      const successContainer = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `<a:checkmark:1482036290022015014> **VC Created!**\nYour private voice channel **${vcName}** is now ready in the Premium category.\nYou can manage it using \`/vc manage\`.`
        ));
      return interaction.editReply({ components: [successContainer], flags: MessageFlags.IsComponentsV2 });
    }
  }
];