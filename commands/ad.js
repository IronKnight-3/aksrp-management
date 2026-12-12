const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ad')
    .setDescription('Displays the official Arkansas State Roleplay advertisement.'),

  async execute(interaction) {
    const adContent = 
      `## Welcome to Arkansas State Roleplay\n` +
      `Welcome to Arkansas State Roleplay. Whether you're protecting the streets, responding to emergencies, or living life as a civilian, there's a place for EVERYONE here!\n\n` +
      `# 🚨 Our Departments\n` +
      `> [ 🚓 ] Arkansas State Patrol\n` +
      `> [ 👮 ] Little Rock Police Department\n` +
      `> [ 🚔 ] Pulaski County Sheriff's Office\n` +
      `> [ 🚒 ] Little Rock Fire Department\n` +
      `> [ 🚚 ] Arkansas Department of Transportation\n` +
      `> [ 👨 ] Civilian Operations\n\n` +
      `# 🤩 What We Offer\n` +
      `> Realistic Arkansas-based roleplay\n` +
      `> Professional and organised departments\n` +
      `> Realistic traffic stops and pursuits\n` +
      `> Friendly and welcoming community\n` +
      `> Active staff and community events\n` +
      `> Opportunities to join our departments\n\n` +
      `# 🧑‍🤝‍🧑 People We Want\n` +
      `> We would like people who are active and willing to roleplay and enjoy our server.\n` +
      `> Someone who wants to help and create a long-lasting and fun server genuinely\n` +
      `> We also want professional staff; this includes high ranks and internal affairs!\n` +
      `> We offer staff transfers, as long as it's from a professional and proper server\n` +
      `> Anyone who has had experience in moderation in any professional setting.\n\n` +
      `😄 **Ready to Join Arkansas?**\n` +
      `Join here: \n` +
      `https://discord.gg/567uMsAW58\n` +
      `*Put on your uniforms! Patrol the streets! Enjoy our community!*\n` +
      `**One City. One Community. Endless Possibilities.**`;

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(adContent)
      );

    return interaction.reply({
      components: [container],
      flags: MessageFlags.IsComponentsV2
    });
  }
};