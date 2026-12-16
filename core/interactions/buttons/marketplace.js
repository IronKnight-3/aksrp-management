const { 
  MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, ChannelType, PermissionFlagsBits
} = require('discord.js');
const Verification = require('../../../models/Verification');
const { TIERS, checkOwnership } = require('../../../utils/marketplace');
const MarketplaceAd = require('../../../models/MarketplaceAd');
const MarketplaceConfig = require('../../../models/MarketplaceConfig');
const PremiumVC = require('../../../models/PremiumVC');

const REVIEW_ROLE_ID = '1482035269480747250';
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
    match: i => i.customId === 'mp_queue',
    async handle(interaction) {
      const queueLength = await MarketplaceAd.countDocuments({ guildId: interaction.guild.id, status: 'queued' });
      let config = await MarketplaceConfig.findOne({ guildId: interaction.guild.id });
      
      const COOLDOWN_MS = 5 * 24 * 60 * 60 * 1000;
      const lastPost = config ? new Date(config.lastPostedAt).getTime() : 0;
      const now = Date.now();

      const timeUntilNextSlot = Math.max(0, lastPost + COOLDOWN_MS - now);
      const nextSlotUnix = Math.floor((now + timeUntilNextSlot) / 1000);
      const theirTurnWait = timeUntilNextSlot + (queueLength * COOLDOWN_MS);
      const theirTurnUnix = Math.floor((now + theirTurnWait) / 1000);

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <:internet:1509564951487057970> Marketplace Queue`))
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `**Ads currently in queue:** \`${queueLength}\`\n` +
            `**Next ad posts:** ${timeUntilNextSlot > 0 ? `<t:${nextSlotUnix}:R>` : '`Right Now`'}`
        ))
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `> *If you bought an ad right now, it would be posted around:*\n` +
            `> <t:${theirTurnUnix}:F> (<t:${theirTurnUnix}:R>)`
        ));

      return interaction.reply({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
    }
  },
  {
    match: i => i.customId === 'mp_claim',
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const verifyData = await Verification.findOne({ discordId: interaction.user.id });
      if (!verifyData) {
        return interaction.editReply(ephemeralEmbed('You must be verified to claim this. Please use the verification panel first.', true));
      }

      const unclaimedAds = [];
      const unclaimedRoles = [];

      for (const [gpId, tierData] of Object.entries(TIERS)) {
        const owns = await checkOwnership(verifyData.robloxId, gpId);
        if (owns) {
          if (tierData.type === 'role') {
            const member = await interaction.guild.members.fetch(interaction.user.id);
            if (!member.roles.cache.has(tierData.roleId)) unclaimedRoles.push({ id: gpId, ...tierData });
          } else {
            const existing = await MarketplaceAd.findOne({ 
              userId: interaction.user.id, 
              gamepassId: gpId, 
              status: { $in: ['awaiting_dm', 'pending_review', 'queued', 'posted'] } 
            });
            if (!existing) unclaimedAds.push({ id: gpId, ...tierData });
          }
        }
        await new Promise(resolve => setTimeout(resolve, 500)); 
      }

      if (unclaimedAds.length === 0 && unclaimedRoles.length === 0) {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <a:xmark:1482372774684000306> Purchase Not Found`))
          .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`> We could not find any unclaimed Gamepass purchases linked to your Roblox account.\n\n**Please Note:**\n• You may have already claimed this tier and it is in the queue.\n• **Roblox Inventory Privacy** must be set to **"Everyone"**.`))
          .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('Open Support Ticket').setStyle(ButtonStyle.Link).setURL('https://discord.com/channels/1459609014475166024/1459609015809085492')
          ));
        return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
      }

      let roleString = '';
      if (unclaimedRoles.length > 0) {
        const member = await interaction.guild.members.fetch(interaction.user.id);
        for (const role of unclaimedRoles) {
          await member.roles.add(role.roleId).catch(() => null);
          roleString += `<@&${role.roleId}>, `;

          if (role.roleId === PREMIUM_ROLE_ID) {
            const existingVC = await PremiumVC.findOne({ guildId: interaction.guild.id, userId: interaction.user.id });
            if (!existingVC) {
              const dmVCContainer = new ContainerBuilder()
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(
                  `<a:checkmark:1482036290022015014> **Premium Verified!**\n` +
                  `You have been given the <@&${PREMIUM_ROLE_ID}> role.\n\n` +
                  `Please click the button below to set up your private Voice Channel name.`
                ))
                .addActionRowComponents(new ActionRowBuilder().addComponents(
                  new ButtonBuilder().setCustomId(`mp_vc_setup_${interaction.guild.id}`).setLabel('Set Up My VC').setStyle(ButtonStyle.Success)
                ));
              const user = await interaction.client.users.fetch(interaction.user.id);
              await user.send({ components: [dmVCContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
            }
          }
        }
      }

      if (unclaimedAds.length === 0) {
        return interaction.editReply(ephemeralEmbed(`Success! You have been given the following roles: ${roleString.slice(0, -2)}\nCheck your DMs to set up your Premium VC.`));
      }

      try {
        const user = await interaction.client.users.fetch(interaction.user.id);
        
        let msgContent = `<a:checkmark:1482036290022015014> **Purchase Verified!**\n`;
        if (unclaimedRoles.length > 0) msgContent += `You have been given the roles: ${roleString.slice(0, -2)}\n\n`;
        msgContent += `Please select which advertisement you want to claim below:`;

        const actionRows = [];
        for (let i = 0; i < unclaimedAds.length; i += 5) {
           const row = new ActionRowBuilder();
           unclaimedAds.slice(i, i + 5).forEach(ad => {
              row.addComponents(new ButtonBuilder().setCustomId(`mp_dm_start_${interaction.guild.id}_${ad.id}`).setLabel(`Claim ${ad.name}`).setStyle(ButtonStyle.Primary));
           });
           actionRows.push(row);
        }
        
        const dmContainer = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(msgContent));
        
        for (const row of actionRows) dmContainer.addActionRowComponents(row);

        await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 });
      } catch (e) {
        await MarketplaceAd.deleteOne({ userId: interaction.user.id, status: 'awaiting_dm' });
        return interaction.editReply(ephemeralEmbed('Your DMs are closed! Please open your DMs and click Claim again.', true));
      }

      return interaction.editReply(ephemeralEmbed('Verified! Check your DMs to select which advertisement you want to claim.'));
    }
  },
  {
    match: i => i.customId.startsWith('mp_dm_start_'),
    async handle(interaction) {
      const parts = interaction.customId.split('_');
      const guildId = parts[3] || interaction.guildId || process.env.GUILD_ID || '1459609014475166024';
      const gpId = parts[4] || parts[3]; // Fallback for old buttons
      
      const verifyData = await Verification.findOne({ discordId: interaction.user.id });
      if (!verifyData) {
        return interaction.reply(ephemeralEmbed('Your verification data was lost. Please verify again in the server.', true));
      }

      await MarketplaceAd.create({
        guildId: guildId,
        userId: interaction.user.id,
        robloxId: verifyData.robloxId,
        gamepassId: gpId,
        status: 'awaiting_dm'
      });

      const modal = new ModalBuilder()
        .setCustomId(`mp_dm_submit_${gpId}`)
        .setTitle('Submit Advertisement Details');

      const adInput = new TextInputBuilder()
        .setCustomId('ad_content')
        .setLabel('Paste your Advertisement text here')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1900)
        .setPlaceholder('Make sure your server invite is included!');

      modal.addComponents(new ActionRowBuilder().addComponents(adInput));

      if (gpId === '1899127503') {
        const prizeInput = new TextInputBuilder()
          .setCustomId('giveaway_prize')
          .setLabel('What is the Giveaway Prize?')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(100)
          .setPlaceholder('e.g., 1000 Robux, 1 Month Nitro, etc.');
        modal.addComponents(new ActionRowBuilder().addComponents(prizeInput));
      }

      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('mp_dm_resubmit_'),
    async handle(interaction) {
      // customId: mp_dm_resubmit_<guildId>_<gamepassId>_<adId>. Discord snowflakes never
      // contain underscores, so parse by the fixed prefix and the LAST segment
      // (adId) instead of fragile fixed indexes - a missing guildId segment
      // used to shift everything and the modal never reopened.
      const rest = interaction.customId.slice('mp_dm_resubmit_'.length).split('_').filter(Boolean);
      const adId = rest[rest.length - 1];
      const gpId = rest.length >= 2 ? rest[rest.length - 2] : null;
      const guildId = rest.length >= 3 ? rest[0] : (interaction.guildId || process.env.GUILD_ID || '1459609014475166024');

      if (!adId || !/^[0-9A-Za-z]{10,30}$/.test(adId)) {
        return interaction.reply(ephemeralEmbed('This resubmit button is malformed or outdated. Please contact staff.', true));
      }
      const reopened = await MarketplaceAd.findByIdAndUpdate(adId, { status: 'awaiting_dm', denyReason: null }, { new: true }).catch(() => null);
      if (!reopened) {
        return interaction.reply(ephemeralEmbed('This advertisement no longer exists. Please contact staff.', true));
      }

      const modal = new ModalBuilder()
        .setCustomId(`mp_dm_submit_${gpId}`)
        .setTitle('Resubmit Advertisement Details');

      const adInput = new TextInputBuilder()
        .setCustomId('ad_content')
        .setLabel('Paste your updated Advertisement text')
        .setStyle(TextInputStyle.Paragraph)
        .setRequired(true)
        .setMaxLength(1900)
        .setPlaceholder('Make sure you fix the reason it was denied!');

      modal.addComponents(new ActionRowBuilder().addComponents(adInput));

      if (gpId === '1899127503') {
        const prizeInput = new TextInputBuilder()
          .setCustomId('giveaway_prize')
          .setLabel('What is the Giveaway Prize?')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(100);
        modal.addComponents(new ActionRowBuilder().addComponents(prizeInput));
      }

      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('mp_approve_'),
    async handle(interaction) {
      const member = interaction.member;
      const requiredRole = interaction.guild.roles.cache.get(REVIEW_ROLE_ID);
      if (interaction.user.id !== interaction.guild.ownerId && (!requiredRole || member.roles.highest.position < requiredRole.position)) {
        return interaction.reply(ephemeralEmbed('You do not have permission to approve ads.', true));
      }

      await interaction.deferUpdate();
      const adId = interaction.customId.replace('mp_approve_', '');
      const ad = await MarketplaceAd.findById(adId);
      
      if (!ad || ad.status !== 'pending_review') {
        return interaction.followUp(ephemeralEmbed('This ad has already been processed.', true));
      }

      ad.status = 'queued';
      await ad.save();

      const user = await interaction.client.users.fetch(ad.userId).catch(() => null);
      if (user) {
        user.send(`<a:checkmark:1482036290022015014> **Ad Approved!**\nYour advertisement for the **${TIERS[ad.gamepassId]?.name || 'Ad'}** has been approved by staff and added to the queue.`).catch(() => null);
      }

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <a:checkmark:1482036290022015014> Ad Approved`))
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`Approved by <@${interaction.user.id}>. It is now in the queue.`));
      
      await interaction.editReply({ components: [container] }).catch(() => null);
    }
  },
  {
    match: i => i.customId.startsWith('mp_deny_'),
    async handle(interaction) {
      const member = interaction.member;
      const requiredRole = interaction.guild.roles.cache.get(REVIEW_ROLE_ID);
      if (interaction.user.id !== interaction.guild.ownerId && (!requiredRole || member.roles.highest.position < requiredRole.position)) {
        return interaction.reply(ephemeralEmbed('You do not have permission to deny ads.', true));
      }

      const adId = interaction.customId.replace('mp_deny_', '');
      
      const modal = new ModalBuilder()
        .setCustomId(`mp_deny_modal_${adId}`)
        .setTitle('Deny Advertisement')
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('deny_reason')
            .setLabel('Reason for Denial')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(500)
            .setPlaceholder('e.g., Contains inappropriate language, missing invite link, etc.')
        ));

      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('mp_vc_setup_'),
    async handle(interaction) {
      // Fallback to process.env.GUILD_ID if clicking an old button
      const guildId = interaction.customId.split('_')[3] || interaction.guildId || process.env.GUILD_ID || '1459609014475166024';
      const modal = new ModalBuilder()
        .setCustomId(`mp_vc_name_modal_${guildId}`)
        .setTitle('Setup Your Premium VC')
        .addComponents(new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('vc_name')
            .setLabel('Voice Channel Name')
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(100)
            .setPlaceholder('Enter the name for your VC')
        ));
      return interaction.showModal(modal);
    }
  },
  {
    match: i => i.customId.startsWith('mp_claim_gift_'),
    async handle(interaction) {
      const parts = interaction.customId.split('_');
      const guildId = parts[3] || interaction.guildId || process.env.GUILD_ID || '1459609014475166024';
      const tierId = parts[4] || parts[3];
      const tier = TIERS[tierId];

      const guild = await interaction.client.guilds.fetch(guildId).catch(() => null);
      if (!guild) return interaction.reply(ephemeralEmbed('Could not find the server.', true));

      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member) return interaction.reply(ephemeralEmbed('You are not in the server anymore.', true));

      await interaction.deferUpdate();

      try {
        const disabledRow = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('disabled').setLabel('Claimed').setStyle(ButtonStyle.Secondary).setDisabled(true)
        );
        const oldContainer = interaction.message.components[0].toJSON();
        oldContainer.components = oldContainer.components.filter(c => c.type !== 1);
        oldContainer.components.push(disabledRow.toJSON());
        await interaction.message.edit({ components: [oldContainer], flags: MessageFlags.IsComponentsV2 });
      } catch (e) { }

      if (tier.type === 'role') {
        await member.roles.add(tier.roleId).catch(() => null);

        if (tier.roleId === PREMIUM_ROLE_ID) {
          const existingVC = await PremiumVC.findOne({ guildId: guild.id, userId: interaction.user.id });
          if (!existingVC) {
            const dmVCContainer = new ContainerBuilder()
              .addTextDisplayComponents(new TextDisplayBuilder().setContent(
                `<a:checkmark:1482036290022015014> **Premium Claimed!**\n` +
                `You have been given the <@&${PREMIUM_ROLE_ID}> role.\n\n` +
                `Please click the button below to set up your private Voice Channel name.`
              ))
              .addActionRowComponents(new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`mp_vc_setup_${guild.id}`).setLabel('Set Up My VC').setStyle(ButtonStyle.Success)
              ));
            await interaction.user.send({ components: [dmVCContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
          }
        }
      } else {
        const verifyData = await Verification.findOne({ discordId: interaction.user.id });
        if (!verifyData) {
           return interaction.followUp(ephemeralEmbed('You must be verified to claim this Ad. Please verify in the server.', true));
        }
        
        await MarketplaceAd.create({
          guildId: guild.id,
          userId: interaction.user.id,
          robloxId: verifyData.robloxId,
          gamepassId: tierId,
          status: 'awaiting_dm'
        });
        
        const dmContainer = new ContainerBuilder()
              .addTextDisplayComponents(new TextDisplayBuilder().setContent(
                `<a:checkmark:1482036290022015014> **Ad Claimed!**\n` +
                `Please click the button below to fill out your advertisement details.`
              ))
              .addActionRowComponents(new ActionRowBuilder().addComponents(
                new ButtonBuilder().setCustomId(`mp_dm_start_${guild.id}_${tierId}`).setLabel('Submit Ad Details').setStyle(ButtonStyle.Success)
              ));
        await interaction.user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
    }
  }
];
