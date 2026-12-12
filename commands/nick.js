const { SlashCommandBuilder, PermissionFlagsBits } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const MIN_ROLE = '1482035269480747250';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('nick')
    .setDescription('Changes a users nickname within the server.')
    .addUserOption(o => o.setName('user').setDescription('The member to modify').setRequired(true))
    .addStringOption(o => o.setName('nickname').setDescription('The new nickname (Leave blank to reset)').setRequired(false))
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageNicknames),

  async execute(interaction) {
    await interaction.deferReply({ ephemeral: true });
    const { guild } = interaction;

    // Strict safety role verification layer matching your layout systems
    const baseRole = guild.roles.cache.get(MIN_ROLE);
    if (!baseRole) return interaction.editReply({ content: '<a:xmark:1482372774684000306> Required permission tier role not found.' });
    if (interaction.member.roles.highest.position < baseRole.position && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MIN_ROLE);
    }

    const targetUser = interaction.options.getUser('user');
    const newNick = interaction.options.getString('nickname') || null; // If null, it clears it

    try {
      const targetMember = await guild.members.fetch(targetUser.id);
      
      // Hierarchy check to prevent crashes against server owners or administrators
      if (targetMember.roles.highest.position >= interaction.guild.members.me.roles.highest.position) {
        return interaction.editReply({ content: '<a:xmark:1482372774684000306> I cannot change the nickname of this user due to role hierarchy.' });
      }

      await targetMember.setNickname(newNick);
      
      return interaction.editReply({ 
        content: newNick 
          ? `<a:checkmark:1482036290022015014> Successfully updated <@${targetUser.id}>'s nickname to **${newNick}**.` 
          : `<a:checkmark:1482036290022015014> Successfully reset <@${targetUser.id}>'s nickname back to default.`
      });

    } catch (err) {
      console.error(err);
      await interaction.editReply({ content: '<a:xmark:1482372774684000306> Failed to modify user nickname. Verify my permissions.' });
    }
  }
};