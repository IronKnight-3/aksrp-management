const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, SectionBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('dashboard')
    .setDescription('Get a link to the AKSRP web dashboard.'),

  async execute(interaction) {
    const url = (process.env.DASHBOARD_URL || '').trim();
    if (!url) {
      return interaction.reply({
        content: 'The dashboard link is not configured yet (set `DASHBOARD_URL` on the bot).',
        flags: MessageFlags.Ephemeral,
      });
    }

    const container = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `# 🌐 AKSRP Web Dashboard\n` +
        `Staff tools, shifts, tickets, infractions, appeals and more — sign in with Discord to continue.`
      ))
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `**Manage your panel**\nClock in, check quotas, file tickets and track your record from the web dashboard.`
          ))
          .setButtonAccessory(
            new ButtonBuilder()
              .setLabel('Open Dashboard')
              .setEmoji('🌐')
              .setStyle(ButtonStyle.Link)
              .setURL(url)
          )
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `-# Signed in with Discord · ${url}`
      ));

    return interaction.reply({
      components: [container],
      flags: [MessageFlags.IsComponentsV2],
      allowedMentions: { parse: [] },
    });
  },
};
