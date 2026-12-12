const { 
  SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, 
  ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, MediaGalleryItemBuilder,
  SeparatorBuilder, SeparatorSpacingSize 
} = require('discord.js');
const HRApproval = require('../models/HRApproval');

const APPROVAL_CHANNEL_ID = '1579539747351568474';
const REQUESTER_ROLE_ID = '1459609014865236034';
const HR_ROLE_ID = '1482033963781325002';

const TOP_BANNER = 'https://cdn.discordapp.com/attachments/1459609025254527205/1579540434986868967/Arkansas_Banner12.png?ex=6b18352a&is=6b16e3aa&hm=d8738462139675000835c68aa7b9f81e75620b3e815c3f79df146b1a4131440b';
const BOTTOM_BANNER = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b17fec3&is=6b16ad43&hm=509c5b94e9fedb98c6a34a648821522d8616432d3594c51fc35b3616a5960dc7';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('hr-approval')
    .setDescription('Request approval from High Ranks to run in-game commands.')
    .addStringOption(o => o.setName('command').setDescription('The command you want to run').setRequired(true)
      .addChoices(
        { name: 'Hint', value: 'hint' },
        { name: 'Shutdown', value: 'shutdown' }
      ))
    .addStringOption(o => o.setName('reason').setDescription('Why do you need to run this command?').setRequired(true)),

  async execute(interaction) {
    if (!interaction.member.roles.cache.has(REQUESTER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({ content: '<a:xmark:1482372774684000306> You must have the Staff Team role to request HR approval.', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const command = interaction.options.getString('command');
    const reason = interaction.options.getString('reason');

    const approval = await HRApproval.create({
      guildId: interaction.guild.id,
      submitterId: interaction.user.id,
      command,
      reason,
      status: 'pending'
    });

    const channel = await interaction.guild.channels.fetch(APPROVAL_CHANNEL_ID).catch(() => null);
    if (!channel) {
      return interaction.editReply({ content: '<a:xmark:1482372774684000306> Could not find the approval channel. Please contact an admin.' });
    }

    const timestamp = Math.floor(Date.now() / 1000);
    const commandText = command === 'hint' ? ':hint' : ':shutdown';

    const container = new ContainerBuilder()
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(TOP_BANNER)))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `## Staff Approval\n` +
        `-# CC: <@&${HR_ROLE_ID}> | <@${interaction.user.id}>\n` +
        `<@${interaction.user.id}> has requested approval to run the **${commandText}** command, select the appropriate action below.\n` +
        `**Information:**\n` +
        `> - Requested by: <@${interaction.user.id}>\n` +
        `> - Requested command: \`${commandText} ${reason}\`\n` +
        `> - Requested <t:${timestamp}:R>`
      ))
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`hr_approve_${approval._id}`).setLabel('Approve').setStyle(ButtonStyle.Success).setEmoji({ id: '1482036290022015014', name: 'checkmark', animated: true }),
        new ButtonBuilder().setCustomId(`hr_deny_${approval._id}`).setLabel('Deny').setStyle(ButtonStyle.Danger).setEmoji({ id: '1482372774684000306', name: 'xmark', animated: true })
      ))
      .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BOTTOM_BANNER)));

    const msg = await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    
    if (msg) {
      approval.messageId = msg.id;
      await approval.save();
    }

    return interaction.editReply({ content: `<a:checkmark:1482036290022015014> Your request for **${commandText}** has been sent to the High Ranks for approval.` });
  }
};