const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const { requestConfirmation } = require('../utils/confirm');
const Promotion = require('../models/Promotion');
const { applyPromotion } = require('../utils/promotions');
const { syncRank } = require('../utils/robloxGroup'); // <-- ADDED
const {
  TEAM_TAGS, OWNERS_ROLE_ID, HIGH_RANK_THRESHOLD_INDEX,
  PROMOTE_COMMAND_GATE_INDEX, COOLDOWN_OVERRIDE_INDEX, PROMOTABLE_STAFF_ROLE_ID,
  getRank, getMemberRank, getMemberSeniority, searchRanks, isTeamTag, hasPromoteAccess
} = require('../utils/ranks');

const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const CHECK = '<a:checkmark:1482036290022015014>';
const XMARK = '<a:xmark:1482372774684000306>';

async function replyError(interaction, message) {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${XMARK} ${message}`));
  const payload = { components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
  if (interaction.deferred || interaction.replied) return interaction.editReply(payload);
  return interaction.reply(payload);
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('promote')
    .setDescription('Promote a staff member to a new rank in the WDCRP staff structure.')
    .addUserOption(option => option.setName('member').setDescription('The staff member to promote').setRequired(true))
    .addStringOption(option =>
      option.setName('rank')
        .setDescription('The new rank to promote them to')
        .setRequired(true)
        .setAutocomplete(true)
    )
    .addStringOption(option => option.setName('reason').setDescription('Reason for the promotion').setRequired(true))
    .addStringOption(option => option.setName('notes').setDescription('Optional additional notes').setRequired(false)),

  async autocomplete(interaction) {
    const focused = interaction.options.getFocused();
    const matches = searchRanks(focused);
    try {
      await interaction.respond(matches.map(r => ({ name: r.name, value: r.id })));
    } catch (err) {
      console.error('promote autocomplete failed:', err.message);
    }
  },

  async execute(interaction) {
    const isGuildOwner = interaction.user.id === interaction.guild.ownerId;

    if (!hasPromoteAccess(interaction.member, isGuildOwner)) {
      return denyMissingRole(
        interaction,
        TEAM_TAGS.management,
        'or any higher-ranking staff role (Ownership/Directive Team and above).'
      );
    }
    const promoterRank = getMemberSeniority(interaction.member);

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetUser = interaction.options.getUser('member');
    const rankId = interaction.options.getString('rank');
    const reason = interaction.options.getString('reason');
    const notes = interaction.options.getString('notes');

    if (targetUser.bot) return replyError(interaction, 'You can\'t promote a bot.');

    const newRank = getRank(rankId);
    if (!newRank || isTeamTag(newRank.id)) {
      return replyError(interaction, 'Unrecognized rank - please pick one of the suggestions from the `rank` autocomplete list rather than typing it manually.');
    }

    const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
    if (!targetMember) return replyError(interaction, 'That user isn\'t a member of this server.');

    if (!targetMember.roles.cache.has(PROMOTABLE_STAFF_ROLE_ID)) {
      return replyError(interaction, `${targetMember} doesn't have the <@&${PROMOTABLE_STAFF_ROLE_ID}> role, so they aren't eligible to be promoted.`);
    }

    if (newRank.id === OWNERS_ROLE_ID && !isGuildOwner) {
      return replyError(interaction, 'Only the physical server owner can promote someone to **Owners**.');
    }

    if (!isGuildOwner && newRank.index < promoterRank.index) {
      return replyError(interaction, `You can only promote members up to your own highest rank (**${promoterRank.name}**). **${newRank.name}** outranks you.`);
    }

    const currentRank = getMemberRank(targetMember);
    if (currentRank && newRank.index >= currentRank.index) {
      return replyError(interaction, `${targetMember} already holds **${currentRank.name}**, which is the same rank or higher than **${newRank.name}**. /promote only moves someone up the ladder.`);
    }

    const triggersCooldown = newRank.index <= HIGH_RANK_THRESHOLD_INDEX;
    let cooldownOverridden = false;

    if (triggersCooldown) {
      const canOverride = isGuildOwner || promoterRank.index <= COOLDOWN_OVERRIDE_INDEX;
      const lastPromotion = await Promotion.findOne({ guildId: interaction.guild.id, discordId: targetMember.id }).sort({ timestamp: -1 });

      if (lastPromotion) {
        const elapsed = Date.now() - lastPromotion.timestamp.getTime();
        if (elapsed < COOLDOWN_MS) {
          const lastPromotedUnix = Math.floor(lastPromotion.timestamp.getTime() / 1000);
          const eligibleAgainUnix = Math.floor((lastPromotion.timestamp.getTime() + COOLDOWN_MS) / 1000);

          if (!canOverride) {
            return replyError(interaction, `**Promotion Cooldown:** ${targetMember} was last promoted <t:${lastPromotedUnix}:R> and isn't eligible again until <t:${eligibleAgainUnix}:F>.\nOnly <@&${TEAM_TAGS.ownership}> (or higher) can override this cooldown.`);
          }

          const confirmed = await requestConfirmation(interaction, {
            title: 'Promotion Cooldown Active',
            body: `${targetMember} was last promoted <t:${lastPromotedUnix}:R> and isn't normally eligible again until <t:${eligibleAgainUnix}:F>.\n\nYou hold Ownership/Directive Team (or higher), so you're able to override this. Confirm to promote them to **${newRank.name}** anyway.`,
            confirmLabel: 'Override & Promote',
            cancelLabel: 'Cancel'
          });

          if (!confirmed) {
            return interaction.editReply({
              components: [new ContainerBuilder().addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`### ${XMARK} Promotion Cancelled\nNo changes were made.`)
              )],
              flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
              allowedMentions: { parse: [] }
            });
          }
          cooldownOverridden = true;
        }
      }
    }

    const outcome = await applyPromotion(interaction.guild, targetMember, newRank, {
      promotedById: interaction.user.id,
      reason,
      notes,
      cooldownOverridden
    });

    if (!outcome.ok) {
      return replyError(interaction, `${outcome.error} Nothing was changed.`);
    }

    // SYNC ROBLOX RANK
    const syncResult = await syncRank(targetMember.id, newRank.id, 'promote');
    const syncNote = syncResult.ok ? '' : `\n-# <:hazard:1516053028258451456> Roblox Group Sync failed: ${syncResult.error}`;

    const confirmContainer = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### ${CHECK} Promotion Complete\n` +
        `${targetMember} promoted to **${newRank.name}**${outcome.announced ? '.' : ' - **could not find/post to the announcement channel**.'}` +
        (cooldownOverridden ? `\n-# Cooldown override used (Ownership/Directive Team+).` : '') +
        syncNote
      ));

    return interaction.editReply({ components: [confirmContainer], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
};