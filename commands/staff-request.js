const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const { sendStaffRequest, STAFF_REQUEST_ROLE_ID } = require('../utils/staffRequest');

const CHECK = '<a:checkmark:1482036290022015014>';
const XMARK = '<a:xmark:1482372774684000306>';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('staff-request')
    .setDescription('Ping staff to join ER:LC and go on duty.'),

  async execute(interaction) {
    const isGuildOwner = interaction.user.id === interaction.guild.ownerId;
    if (!interaction.member.roles.cache.has(STAFF_REQUEST_ROLE_ID) && !isGuildOwner) {
      return denyMissingRole(interaction, STAFF_REQUEST_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    let outcome;
    try {
      outcome = await sendStaffRequest(interaction.guild, {
        type: 'manual',
        initiatorId: interaction.user.id
      });
    } catch (err) {
      console.error('Manual staff request failed:', err);
      return interaction.editReply({
        components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `### ${XMARK} Staff Request Not Sent\n> The request failed: \`${err.message}\``
        ))],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
      });
    }

    if (!outcome.ok) {
      const message = outcome.error === 'cooldown'
        ? `> A staff request was already sent recently — try again <t:${Math.floor(outcome.retryAt.getTime() / 1000)}:R>.`
        : `> Couldn't send the staff request (\`${outcome.error}\`).`;

      return interaction.editReply({
        components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `### ${XMARK} Staff Request Not Sent\n${message}`
        ))],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
      });
    }

    return interaction.editReply({
      components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### ${CHECK} Staff Request Sent\n> Posted in ${outcome.channel}.`
      ))],
      flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
      allowedMentions: { parse: [] }
    });
  }
};
