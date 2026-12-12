const {
  SlashCommandBuilder, MessageFlags, ModalBuilder, TextInputBuilder, TextInputStyle, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, ContainerBuilder, TextDisplayBuilder
} = require('discord.js');
const infractions = require('../utils/infractions');
const { denyMissingRole } = require('../utils/permissions');
const { HIGH_RANK_ROLE_ID, getMemberRank, getRank, searchRanks, isTeamTag } = require('../utils/ranks');

const MAX_EVIDENCE_BYTES = 8 * 1024 * 1024;

function buildModal(type, key, targetName) {
  const modal = new ModalBuilder()
    .setCustomId(`infraction_modal_${type}_${key}`)
    .setTitle(`${infractions.TYPES[type].label} — ${targetName}`.slice(0, 45));

  if (type === 'suspension') {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('duration').setLabel('Suspension length')
        .setPlaceholder('e.g. 3d, 12h, 1w (1 hour to 30 days)')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(20)
    ));
  }

  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder()
      .setCustomId('reason').setLabel('Reason — what did they do?')
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(5).setMaxLength(900)
  ));

  if (type === 'termination') {
    modal.addComponents(new ActionRowBuilder().addComponents(
      new TextInputBuilder()
        .setCustomId('blacklist').setLabel('Blacklist them from staff? (yes / no)')
        .setPlaceholder('yes or no')
        .setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(3)
    ));
  }
  return modal;
}

module.exports = {
  buildModal,
  data: new SlashCommandBuilder()
    .setName('infract')
    .setDescription('Issue a staff infraction, including demotions and terminations.')
    .addUserOption(option => option.setName('member').setDescription('The staff member to infract').setRequired(true))
    .addStringOption(option =>
      option.setName('type').setDescription('What kind of infraction').setRequired(true)
        .addChoices(
          { name: 'Warning (max 2)', value: 'warning' },
          { name: 'Verbal Warning (repeatable)', value: 'verbal_warning' },
          { name: 'Strike (3 = 3-day suspension, 4 = 5-day, 5 = termination)', value: 'strike' },
          { name: 'Suspension', value: 'suspension' },
          { name: 'Investigation', value: 'investigation' },
          { name: 'Termination', value: 'termination' },
          { name: 'Demotion', value: 'demotion' }
        ))
    .addAttachmentOption(option =>
      option.setName('evidence').setDescription('Evidence picture (required) — only shown in the infraction log').setRequired(true))
    .addStringOption(option => option.setName('rank').setDescription('The lower rank to demote them to (required for demotions)').setAutocomplete(true).setRequired(false)),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused();
    await interaction.respond(searchRanks(focused).map(rank => ({ name: rank.name, value: rank.id }))).catch(err => console.error('infract rank autocomplete failed:', err.message));
  },

  async execute(interaction) {
    if (!infractions.hasInfractionAccess(interaction.member)) {
      return denyMissingRole(interaction, HIGH_RANK_ROLE_ID);
    }

    const fail = text => interaction.reply({ content: `<a:xmark:1482372774684000306> ${text}`, flags: MessageFlags.Ephemeral });

    const target = interaction.options.getMember('member');
    const type = interaction.options.getString('type');
    const evidence = interaction.options.getAttachment('evidence');
    const newRankId = interaction.options.getString('rank');

    if (!target) return fail('That person isn\'t in this server.');
    if (!evidence.contentType?.startsWith('image/')) return fail('The evidence has to be a **picture** (png, jpg, gif or webp).');
    if (evidence.size > MAX_EVIDENCE_BYTES) return fail('That picture is too large — keep it under 8 MB.');

    const eligibility = await infractions.checkTargetEligibility(interaction.guild, interaction.member, target);
    if (!eligibility.ok) return fail(eligibility.error);

    const rules = await infractions.checkTypeRules(interaction.guild.id, target.id, type);
    if (!rules.ok) return fail(rules.error);

    if (type === 'demotion') {
      const currentRank = getMemberRank(target);
      const newRank = getRank(newRankId);
      if (!newRank || isTeamTag(newRank.id)) return fail('Choose the lower staff rank using the rank suggestions.');
      if (!currentRank) return fail('That staff member has no current rank to demote.');
      if (newRank.index <= currentRank.index) return fail(`Choose a rank below their current rank (**${currentRank.name}**).`);
    }

    const key = infractions.storePending({
      guildId: interaction.guild.id, issuerId: interaction.user.id, targetId: target.id, targetName: target.user.username, type,
      newRankId,
      evidence: { url: evidence.url, name: evidence.name, contentType: evidence.contentType }
    });

    if (type === 'verbal_warning' && rules.notice) {
      const warningContainer = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### Verbal Warning History\n${rules.notice}\n\nContinue to issue another verbal warning?`
      )).addActionRowComponents(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`infraction_verbal_continue_${key}`).setLabel('Continue').setStyle(ButtonStyle.Secondary)
      ));
      return interaction.reply({ components: [warningContainer], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }

    await interaction.showModal(buildModal(type, key, target.user.username));
  }
};
