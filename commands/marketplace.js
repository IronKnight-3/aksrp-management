const { 
  SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, 
  SeparatorBuilder, SeparatorSpacingSize, PermissionFlagsBits,
  ActionRowBuilder, ButtonBuilder, ButtonStyle 
} = require('discord.js');
const MarketplaceAd = require('../models/MarketplaceAd');
const { TIERS } = require('../utils/marketplace');
const Verification = require('../models/Verification');
const PremiumVC = require('../models/PremiumVC');

const MANAGER_ROLE_ID = '1482023429719724225';
const PREMIUM_ROLE_ID = '1459609014840328386';

function ephemeralEmbed(text, isError = false) {
  return {
    components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${isError ? '<a:xmark:1482372774684000306> ' : '<a:checkmark:1482036290022015014> '}${text}`))],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('marketplace')
    .setDescription('Manage the Marketplace system.')
    .addSubcommand(sub => sub.setName('queue').setDescription('View all ads currently in the queue.'))
    .addSubcommand(sub => sub
      .setName('give')
      .setDescription('Give a user a marketplace tier for free.')
      .addUserOption(o => o.setName('user').setDescription('The user to give the item to').setRequired(true))
      .addStringOption(o => o.setName('tier').setDescription('The tier to give').setRequired(true)
        .addChoices(
          { name: 'No Ping Ad', value: '1900140583' },
          { name: '@here Ping Ad', value: '1899559532' },
          { name: '@everyone Ping Ad', value: '1900255554' },
          { name: 'Sponsored Giveaway', value: '1899127503' },
          { name: 'AKSRP Plus', value: '1899247606' },
          { name: 'AKSRP Premium', value: '1899571639' }
        ))
      .addStringOption(o => o.setName('reason').setDescription('Why are you giving this for free?').setRequired(true)))
    .addSubcommand(sub => sub
      .setName('revoke')
      .setDescription('Revoke a user\'s queued or active marketplace item.')
      .addUserOption(o => o.setName('user').setDescription('The user to revoke from').setRequired(true))
      .addStringOption(o => o.setName('tier').setDescription('The tier to revoke').setRequired(true)
        .addChoices(
          { name: 'No Ping Ad', value: '1900140583' },
          { name: '@here Ping Ad', value: '1899559532' },
          { name: '@everyone Ping Ad', value: '1900255554' },
          { name: 'Sponsored Giveaway', value: '1899127503' },
          { name: 'AKSRP Plus', value: '1899247606' },
          { name: 'AKSRP Premium', value: '1899571639' }
        ))
      .addStringOption(o => o.setName('reason').setDescription('Reason for revoking').setRequired(true))),

  async execute(interaction) {
    const requiredRole = interaction.guild.roles.cache.get(MANAGER_ROLE_ID);
    if (interaction.user.id !== interaction.guild.ownerId && (!requiredRole || interaction.member.roles.highest.position < requiredRole.position)) {
      return interaction.reply(ephemeralEmbed('You do not have permission to use this command.', true));
    }

    const sub = interaction.options.getSubcommand();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    if (sub === 'queue') {
      const ads = await MarketplaceAd.find({ guildId: interaction.guild.id, status: 'queued' }).sort({ queuedAt: 1 });
      
      if (ads.length === 0) {
        return interaction.editReply(ephemeralEmbed('The queue is currently empty.'));
      }

      let list = '';
      ads.forEach((ad, index) => {
        const tierName = TIERS[ad.gamepassId]?.name || 'Unknown';
        list += `**${index + 1}.** <@${ad.userId}> - ${tierName} *(Queued <t:${Math.floor(ad.queuedAt.getTime()/1000)}:R>)*\n`;
      });

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(`## <:internet:1509564951487057970> Marketplace Queue\n\n${list}`));
      
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    if (sub === 'give') {
      const target = interaction.options.getUser('user');
      const tierId = interaction.options.getString('tier');
      const reason = interaction.options.getString('reason');
      const tier = TIERS[tierId];

      // Send them a sleek DM to claim it
      const dmContainer = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `<a:checkmark:1482036290022015014> **You have been gifted a ${tier.name} for free!**\n` +
          `> **Reason:** ${reason}\n\n` +
          `Click the button below to claim your asset.`
        ))
        .addActionRowComponents(new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`mp_claim_gift_${interaction.guild.id}_${tierId}`).setLabel('Claim Asset').setStyle(ButtonStyle.Success)
        ));

      await target.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      return interaction.editReply(ephemeralEmbed(`Successfully sent a **${tier.name}** gift to <@${target.id}>. They have been DMed to claim it.`));
    }

    if (sub === 'revoke') {
      const target = interaction.options.getUser('user');
      const tierId = interaction.options.getString('tier');
      const reason = interaction.options.getString('reason');
      const tier = TIERS[tierId];

      if (tier.type === 'role') {
        const member = await interaction.guild.members.fetch(target.id).catch(() => null);
        if (member) await member.roles.remove(tier.roleId).catch(() => null);

        // If revoking Premium, delete their VC
        if (tier.roleId === PREMIUM_ROLE_ID) {
            const vcRecord = await PremiumVC.findOne({ guildId: interaction.guild.id, userId: target.id });
            if (vcRecord) {
                const vc = await interaction.guild.channels.fetch(vcRecord.channelId).catch(()=>null);
                if (vc) await vc.delete().catch(()=>null);
                await PremiumVC.deleteOne({ _id: vcRecord._id });
            }
        }

        await target.send(`<a:xmark:1482372774684000306> **Your ${tier.name} role has been revoked.**\n> **Reason:** ${reason}`).catch(() => null);
        return interaction.editReply(ephemeralEmbed(`Successfully revoked **${tier.name}** from <@${target.id}>.`));
      } else {
        const ad = await MarketplaceAd.findOne({ guildId: interaction.guild.id, userId: target.id, gamepassId: tierId, status: { $in: ['awaiting_dm', 'pending_review', 'queued'] } });
        if (!ad) return interaction.editReply(ephemeralEmbed('Could not find an active queue entry for that user and tier.', true));

        ad.status = 'revoked';
        await ad.save();

        await target.send(`<a:xmark:1482372774684000306> **Your ${tier.name} advertisement has been revoked.**\n> **Reason:** ${reason}`).catch(() => null);
        return interaction.editReply(ephemeralEmbed(`Successfully revoked the **${tier.name}** ad for <@${target.id}>.`));
      }
    }
  }
};