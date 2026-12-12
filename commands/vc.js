const { 
  SlashCommandBuilder, 
  MessageFlags, 
  ContainerBuilder, 
  TextDisplayBuilder, 
  PermissionFlagsBits,
  ChannelType
} = require('discord.js');
const PremiumVC = require('../models/PremiumVC');

const PREMIUM_ROLE_ID = '1459609014840328386';

function ephemeralEmbed(text, isError = false) {
  return {
    components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${isError ? '<a:xmark:1482372774684000306> ' : '<a:checkmark:1482036290022015014> '}${text}`))],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vc')
    .setDescription('Manage your AKSRP Premium voice channel.')
    .addSubcommand(sub => sub
      .setName('manage')
      .setDescription('Manage your private voice channel.')
      .addStringOption(o => o.setName('name').setDescription('Rename your voice channel').setRequired(false))
      .addIntegerOption(o => o.setName('limit').setDescription('Set the user limit (0 for unlimited)').setRequired(false).setMinValue(0).setMaxValue(99))
      .addMentionableOption(o => o.setName('allow').setDescription('Allow a specific user or role to see/join').setRequired(false))
      .addMentionableOption(o => o.setName('revoke').setDescription('Revoke access for a specific user or role').setRequired(false))),

  async execute(interaction) {
    if (!interaction.member.roles.cache.has(PREMIUM_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply(ephemeralEmbed('You must have the **AKSRP Premium** role to use this command.', true));
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const vcRecord = await PremiumVC.findOne({ guildId: interaction.guild.id, userId: interaction.user.id });
    if (!vcRecord) {
      return interaction.editReply(ephemeralEmbed('You do not have a Premium VC. Please claim your AKSRP Premium asset first.', true));
    }

    const vc = await interaction.guild.channels.fetch(vcRecord.channelId).catch(() => null);
    if (!vc) {
      await PremiumVC.deleteOne({ _id: vcRecord._id });
      return interaction.editReply(ephemeralEmbed('Your Voice Channel was deleted. Please contact staff to have it restored.', true));
    }

    const newName = interaction.options.getString('name');
    const newLimit = interaction.options.getInteger('limit');
    const allowTarget = interaction.options.getMentionable('allow');
    const revokeTarget = interaction.options.getMentionable('revoke');

    let updated = false;
    let logMsg = '';

    if (newName) {
      await vc.setName(newName).catch(() => null);
      logMsg += `> Renamed to **${newName}**.\n`;
      updated = true;
    }

    if (newLimit !== null) {
      await vc.setUserLimit(newLimit).catch(() => null);
      logMsg += `> User limit set to **${newLimit === 0 ? 'Unlimited' : newLimit}**.\n`;
      updated = true;
    }

    if (allowTarget) {
      const type = allowTarget.user ? 'user' : 'role';
      const name = allowTarget.user ? allowTarget.user.username : allowTarget.name;
      await vc.permissionOverwrites.edit(allowTarget.id, {
        ViewChannel: true,
        Connect: true
      }).catch(() => null);
      logMsg += `> Allowed ${type} **${name}** to view and join.\n`;
      updated = true;
    }

    if (revokeTarget) {
      const type = revokeTarget.user ? 'user' : 'role';
      const name = revokeTarget.user ? revokeTarget.username : revokeTarget.name;
      await vc.permissionOverwrites.edit(revokeTarget.id, {
        ViewChannel: false,
        Connect: false
      }).catch(() => null);
      logMsg += `> Revoked access for ${type} **${name}**.\n`;
      updated = true;
    }

    if (!updated) {
      return interaction.editReply(ephemeralEmbed('No changes were provided. Please specify a name, limit, or allow/revoke a user/role.', true));
    }

    return interaction.editReply({
      components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `<a:checkmark:1482036290022015014> **VC Updated**\n${logMsg}`
      ))],
      flags: MessageFlags.IsComponentsV2
    });
  }
};