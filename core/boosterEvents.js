const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const PremiumVC = require('../models/PremiumVC');

const PREMIUM_ROLE_ID = '1459609014840328386';

module.exports = (client) => {
  client.on('guildMemberUpdate', async (oldMember, newMember) => {
    const startedBoosting = !oldMember.premiumSinceTimestamp && newMember.premiumSinceTimestamp;
    const stoppedBoosting = oldMember.premiumSinceTimestamp && !newMember.premiumSinceTimestamp;

    if (startedBoosting) {
      const existingVC = await PremiumVC.findOne({ guildId: newMember.guild.id, userId: newMember.id });
      if (!existingVC) {
        const dmContainer = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `<a:checkmark:1482036290022015014> **Thank you for boosting Arkansas State Roleplay!**\n` +
            `As a token of our appreciation, you now have access to your very own Private Voice Channel and Priority Marketplace Queue.\n\n` +
            `Please click the button below to set up your private Voice Channel name.`
          ))
          .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`mp_vc_setup_${newMember.guild.id}`).setLabel('Set Up My VC').setStyle(ButtonStyle.Success)
          ));
        await newMember.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }
    }

    if (stoppedBoosting) {
      const hasPremium = newMember.roles.cache.has(PREMIUM_ROLE_ID);
      if (!hasPremium) {
        const vcRecord = await PremiumVC.findOne({ guildId: newMember.guild.id, userId: newMember.id });
        if (vcRecord) {
          const vc = await newMember.guild.channels.fetch(vcRecord.channelId).catch(() => null);
          if (vc) await vc.delete().catch(() => null);
          await PremiumVC.deleteOne({ _id: vcRecord._id });
          
          newMember.send('<a:xmark:1482372774684000306> Your server boost has ended, so your Private VC has been deleted. Thank you for supporting us!').catch(() => null);
        }
      }
    }
  });
};