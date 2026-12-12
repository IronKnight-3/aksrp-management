// Shared Yes/No confirmation prompt for destructive actions (server wipes,
// mass data resets, process termination). Call this AFTER the interaction
// has already been deferred (ephemeral or not) — it edits that same reply
// with Confirm/Cancel buttons and waits for a click from the same user.
//
// Returns true if confirmed, false if cancelled or the prompt timed out.
// On timeout/cancel it also cleans up the buttons itself, so callers don't
// need to worry about a stale clickable prompt sitting around.

const { ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');

async function requestConfirmation(interaction, { title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', timeoutMs = 30000 }) {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <:hazard:1516053028258451456> ${title}\n${body}`));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('confirm_yes').setLabel(confirmLabel).setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId('confirm_no').setLabel(cancelLabel).setStyle(ButtonStyle.Secondary)
  );
  container.addActionRowComponents(row);

  const message = await interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });

  try {
    const buttonInteraction = await message.awaitMessageComponent({
      filter: i => i.user.id === interaction.user.id,
      time: timeoutMs
    });
    await buttonInteraction.deferUpdate();
    return buttonInteraction.customId === 'confirm_yes';
  } catch (err) {
    // Either the timeout fired or something went wrong collecting the
    // click — either way, treat it as "not confirmed" and leave the
    // prompt in a clearly-expired state instead of a stale clickable one.
    await interaction.editReply({
      components: [new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### Confirmation Timed Out\nNo response received in time — action cancelled.`)
      )],
      flags: MessageFlags.IsComponentsV2
    }).catch(() => null);
    return false;
  }
}

module.exports = { requestConfirmation };
