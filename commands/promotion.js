const {
  SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle
} = require('discord.js');
const { denyMissingRole } = require('../utils/permissions');
const Promotion = require('../models/Promotion');
const { voidPromotion, PROMOTION_CHANNEL_ID } = require('../utils/promotions');
const { TEAM_TAGS, hasPromoteAccess } = require('../utils/ranks');

const CHECK = '<a:checkmark:1482036290022015014>';
const XMARK = '<a:xmark:1482372774684000306>';
const DOT = '<:dot_Blue:1516055559219187732>';

const HISTORY_LIMIT = 10;
const VOID_BUTTON_ID = 'promotion_manage_void';
const VOID_MODAL_ID = 'promotion_manage_void_modal';
const VOID_REASON_INPUT_ID = 'promotion_manage_void_reason';
const BUTTON_TIMEOUT_MS = 120000;
const MODAL_TIMEOUT_MS = 300000;

function announcementLink(guild, record) {
  return record.announcementMessageId
    ? `<https://discord.com/channels/${guild.id}/${PROMOTION_CHANNEL_ID}/${record.announcementMessageId}>`
    : '*(no announcement found)*';
}

function formatHistoryLine(guild, record, botUserId) {
  const isAutomatic = record.promotedById === botUserId;
  const promoterLabel = isAutomatic ? 'Automatic (shift quota)' : `<@${record.promotedById}>`;
  const overrideNote = record.cooldownOverridden ? ' *(cooldown override)*' : '';
  return (
    `${DOT} <t:${Math.floor(record.timestamp.getTime() / 1000)}:D> — **${record.oldRankName || 'None'}** → **${record.newRankName}**${overrideNote}\n` +
    `-# by ${promoterLabel} · ${record.reason || 'No reason given'}\n` +
    `-# 🔗 ${announcementLink(guild, record)}`
  );
}

function buildHistoryContainer(guild, targetUser, records, botUserId, note = null) {
  const body = records.length
    ? records.map(r => formatHistoryLine(guild, r, botUserId)).join('\n\n')
    : '*No recorded promotion history.*';

  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### Promotion History — ${targetUser.tag}\n` +
      `-# Showing up to the ${HISTORY_LIMIT} most recent` +
      (note ? `\n\n${note}` : '') +
      `\n\n${body}`
    ));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('promotion')
    .setDescription('Manage a staff member\'s promotion history.')
    .addSubcommand(sub =>
      sub.setName('manage')
        .setDescription('View a staff member\'s promotion history and, if needed, void the most recent one')
        .addUserOption(o => o.setName('member').setDescription('The staff member to look up').setRequired(true))
    ),

  async execute(interaction) {
    const isGuildOwner = interaction.user.id === interaction.guild.ownerId;

    // Same access requirement as /promote itself — see hasPromoteAccess's
    // doc comment for why this is deliberately shared rather than
    // duplicated.
    if (!hasPromoteAccess(interaction.member, isGuildOwner)) {
      return denyMissingRole(
        interaction,
        TEAM_TAGS.management,
        'or any higher-ranking staff role (Ownership/Directive Team and above).'
      );
    }

    const targetUser = interaction.options.getUser('member');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const records = await Promotion.find({ guildId: interaction.guild.id, discordId: targetUser.id })
      .sort({ timestamp: -1 })
      .limit(HISTORY_LIMIT);

    const container = buildHistoryContainer(interaction.guild, targetUser, records, interaction.client.user.id);

    if (!records.length) {
      // Nothing to void — just show the (empty) history, no button.
      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }

    container.addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(VOID_BUTTON_ID).setLabel('Void Most Recent Promotion').setStyle(ButtonStyle.Danger)
      )
    );

    const panelMessage = await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

    // Self-contained button -> modal -> void flow, scoped to this one panel
    // (same "collector on the reply message" approach as utils/confirm.js's
    // requestConfirmation, rather than routing through index.js's central
    // customId router — keeps everything promotion-related in one file).
    let buttonInteraction;
    try {
      buttonInteraction = await panelMessage.awaitMessageComponent({
        filter: i => i.user.id === interaction.user.id && i.customId === VOID_BUTTON_ID,
        time: BUTTON_TIMEOUT_MS
      });
    } catch {
      // Timed out with nobody clicking — leave the history visible, just
      // drop the now-inert button instead of leaving a stale one behind.
      return interaction.editReply({
        components: [buildHistoryContainer(interaction.guild, targetUser, records, interaction.client.user.id, '-# This panel has expired — re-run the command to void a promotion.')],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
      }).catch(() => null);
    }

    const modal = new ModalBuilder()
      .setCustomId(VOID_MODAL_ID)
      .setTitle(`Void ${targetUser.username}'s Promotion`)
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId(VOID_REASON_INPUT_ID)
            .setLabel('Reason for voiding this promotion')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
        )
      );
    await buttonInteraction.showModal(modal);

    let modalSubmit;
    try {
      modalSubmit = await buttonInteraction.awaitModalSubmit({
        filter: m => m.user.id === interaction.user.id && m.customId === VOID_MODAL_ID,
        time: MODAL_TIMEOUT_MS
      });
    } catch {
      return interaction.editReply({
        components: [buildHistoryContainer(interaction.guild, targetUser, records, interaction.client.user.id, '-# Void cancelled — no reason was submitted in time.')],
        flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
        allowedMentions: { parse: [] }
      }).catch(() => null);
    }

    const reason = modalSubmit.fields.getTextInputValue(VOID_REASON_INPUT_ID);

    // Re-fetch rather than trusting the list captured when the panel was
    // opened — the "most recent" promotion could theoretically have
    // changed in the time it took to click the button and fill the modal.
    const freshestPromotion = await Promotion.findOne({ guildId: interaction.guild.id, discordId: targetUser.id })
      .sort({ timestamp: -1 });

    if (!freshestPromotion) {
      return modalSubmit.update({
        components: [new ContainerBuilder().addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### ${XMARK} Nothing to Void\n${targetUser}'s promotion history is now empty.`)
        )],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
      });
    }

    const outcome = await voidPromotion(interaction.guild, freshestPromotion, {
      voidedById: interaction.user.id,
      reason
    });

    if (!outcome.ok) {
      return modalSubmit.update({
        components: [new ContainerBuilder().addTextDisplayComponents(
          new TextDisplayBuilder().setContent(`### ${XMARK} Void Failed\n${outcome.error} Nothing was changed.`)
        )],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
      });
    }

    const resultContainer = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### ${CHECK} Promotion Voided\n` +
        `${targetUser}'s promotion to **${freshestPromotion.newRankName}** has been undone` +
        (outcome.memberLeft ? ' — **they\'ve left the server**, so only the record was removed; no roles were changed.' : '.') +
        (outcome.memberLeft || outcome.dmSent ? '' : '\n-# Could not DM them — they may have DMs closed.')
      ));

    return modalSubmit.update({ components: [resultContainer], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
  }
};
