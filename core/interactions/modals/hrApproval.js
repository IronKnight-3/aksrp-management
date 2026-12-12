const { 
  MessageFlags, ContainerBuilder, TextDisplayBuilder, 
  MediaGalleryBuilder, MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize 
} = require('discord.js');
const HRApproval = require('../../../models/HRApproval');

const HR_ROLE_ID = '1482033963781325002';
const TOP_BANNER = 'https://cdn.discordapp.com/attachments/1459609025254527205/1579540434986868967/Arkansas_Banner12.png?ex=6b18352a&is=6b16e3aa&hm=d8738462139675000835c68aa7b9f81e75620b3e815c3f79df146b1a4131440b';
const BOTTOM_BANNER = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b17fec3&is=6b16ad43&hm=509c5b94e9fedb98c6a34a648821522d8616432d3594c51fc35b3616a5960dc7';

module.exports = [
  {
    match: i => i.customId.startsWith('hr_deny_modal_'),
    async handle(interaction) {
      await interaction.deferUpdate();
      
      const approvalId = interaction.customId.replace('hr_deny_modal_', '');
      const reason = interaction.fields.getTextInputValue('deny_reason').trim();
      const approval = await HRApproval.findById(approvalId);

      if (!approval || approval.status !== 'pending') {
        return interaction.followUp({ content: 'This request has already been processed.', flags: MessageFlags.Ephemeral });
      }

      approval.status = 'denied';
      await approval.save();

      const timestamp = Math.floor(Date.now() / 1000);
      const commandText = approval.command === 'hint' ? ':hint' : ':shutdown';

      // Update the embed
      const container = new ContainerBuilder()
        .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(TOP_BANNER)))
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `## Staff Approval\n` +
          `-# CC: <@&${HR_ROLE_ID}> | <@${approval.submitterId}>\n` +
          `<@${approval.submitterId}>'s request to run the **${commandText}** command was **Denied** by <@${interaction.user.id}>.\n` +
          `**Information:**\n` +
          `> - Requested by: <@${approval.submitterId}>\n` +
          `> - Requested command: \`${commandText} ${approval.reason}\`\n` +
          `> - Denied <t:${timestamp}:R>\n` +
          `> - Reason: ${reason}`
        ))
        .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
        .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(BOTTOM_BANNER)));

      await interaction.editReply({ components: [container] }).catch(() => null);
    }
  }
];