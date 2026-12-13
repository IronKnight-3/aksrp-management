const {
  ContainerBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize,
  SectionBuilder, ThumbnailBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags
} = require('discord.js');
const { lookupRobloxUser, createVerificationSession, getVerificationSessionStatus } = require('../utils/dock');
const Verification = require('../models/Verification');
const StaffBlacklist = require('../models/StaffBlacklist');
const TicketBlacklist = require('../models/TicketBlacklist');
const ModCase = require('../models/ModCase');
const { getGuildConfig } = require('../utils/guildConfig');

const UNVERIFIED_ROLE_ID = '1459609014806511775';
const VERIFIED_ROLE_ID = '1459609014852784439';
const VERIFICATION_LOG_CHANNEL_ID = '1482021471197986996';
const LOGO_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575039669674094/Arkansas-verification.png?ex=6b0d6b6c&is=6b0c19ec&hm=14f3f1e390fd4311575e9e4514b803cd6a9c8ce695c9c5ccd275a08328320b22&';
const DOCK_PID = process.env.DOCK_PID || 'PID-pECxvpkG';

// Only this role can post the verification panel
const PANEL_POST_ROLE_IDS_SOURCE = () => ['1482145804440305785'];

function buildVerificationPanel() {
 return new ContainerBuilder()
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(LOGO_URL)
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    // REMOVED SectionBuilder, added text directly to the ContainerBuilder
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:shield1:1515840442023805089> Community Verification`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `To access ***Arkansas State Roleplay*** you'll need to verify your Roblox account, so we can ensure proper moderation and safety!`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Benefits of verification:**\n` +
        `- Access to all Community Channels\n` +
        `- Easier moderation for us\n` +
        `- Access to Tickets\n` +
        `- The <@&${VERIFIED_ROLE_ID}> role`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `-# We strongly advise you to verify - not verifying may lead to moderation action being taken.`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('roblox_verify_now')
          .setLabel('Verify now')
          .setStyle(ButtonStyle.Success)
          .setEmoji({ id: '1515840442023805089', name: 'shield1', animated: false })
      )
    )
    .addSeparatorComponents(new SeparatorBuilder())
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c')
      )
    );
}

// Roblox's own public API (no auth needed) - used to resolve a Roblox ID
// into an actual username for the nickname change and for display panels.
async function fetchRobloxUsername(robloxId) {
  try {
    const response = await fetch(`https://users.roblox.com/v1/users/${robloxId}`);
    if (!response.ok) return null;
    const data = await response.json();
    return data?.name || null;
  } catch {
    return null;
  }
}

function buildStatusContainer({ title, body, accentColor }) {
  return new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# ${title}`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(body)
    );
}

/**
 * The Confirm/Change screen. Nothing is written to the DB, roles, nickname,
 * or the log channel until the user presses Confirm here - this is the gate
 * in front of finalizeVerification().
 */
function buildConfirmContainer(robloxId, robloxUsername) {
  return new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:shield1:1515840442023805089> Confirm Your Roblox Account`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `We found this Roblox account linked via Dock:\n\n` +
        `**${robloxUsername ? robloxUsername : 'Unknown username'}** (\`${robloxId}\`)\n\n` +
        `If this is correct, press **Confirm** to finish verifying. If it isn't you, press ` +
        `**Change** to link a different account instead - nothing has been saved yet.`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`roblox_verify_confirm_${robloxId}`)
          .setLabel('Confirm')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId('roblox_verify_change')
          .setLabel('Change')
          .setStyle(ButtonStyle.Secondary)
      )
    );
}

async function showConfirmScreen(interaction, robloxId) {
  const robloxUsername = await fetchRobloxUsername(robloxId);
  return interaction.editReply({
    components: [buildConfirmContainer(robloxId, robloxUsername)],
    flags: MessageFlags.IsComponentsV2
  });
}

/**
 * Starts a fresh Dock hosted verification session and shows the
 * "You're Almost There!" panel with a real Link button (using Dock's own
 * verifyUrl) plus a Check Status button to confirm once they're done.
 */
async function startVerificationSession(interaction) {
  let session;
  try {
    session = await createVerificationSession(DOCK_PID, interaction.user.id, interaction.guild.id);
  } catch (err) {
    return interaction.editReply({
      components: [buildStatusContainer({
        title: '<a:xmark:1482372774684000306> Verification Failed',
        body: `Could not start a verification session with Dock: \`${err.message}\`. Try again shortly.`,
        accentColor: 0xED4245
      })],
      flags: MessageFlags.IsComponentsV2
    });
  }

  if (!session?.verifyUrl || !session?.sid) {
    return interaction.editReply({
      components: [buildStatusContainer({
        title: '<a:xmark:1482372774684000306> Verification Failed',
        body: `Dock didn't return a valid session. Try again shortly.`,
        accentColor: 0xED4245
      })],
      flags: MessageFlags.IsComponentsV2
    });
  }

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:shield1:1515840442023805089> You're Almost There!`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `We've started the verification process.\n` +
        `To continue, click **Verify Account** below and complete the verification with Dock, ` +
        `then come back and click **Check Status**.`
      )
    )
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Verify Account').setStyle(ButtonStyle.Link).setURL(session.verifyUrl),
        new ButtonBuilder().setCustomId(`roblox_verify_check_${session.sid}`).setLabel('Check Status').setStyle(ButtonStyle.Secondary)
      )
    );

  return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

/**
 * Handles a click on the "Verify now" button.
 *
 * Order of checks (cost-saving - Dock is only ever called when we actually
 * need it):
 *   1. Local DB (`Verification` collection) - if this user already has a
 *      saved record, we skip Dock's API entirely and just show their
 *      current account.
 *   2. Dock's discord-to-roblox lookup - only reached if we have no local
 *      record. If Dock already has them linked, we do NOT write anything
 *      yet; we show the Confirm/Change screen and wait for the user to
 *      press Confirm.
 *   3. Otherwise, start a fresh hosted verification session.
 */
async function handleVerifyButton(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const existingRecord = await Verification.findOne({ discordId: interaction.user.id }).catch(() => null);
  if (existingRecord) {
    // Already verified in our DB - no need to spend a Dock API call.
    return sendCurrentAccountPanel(interaction, existingRecord.robloxId);
  }

  const robloxResult = await lookupRobloxUser(interaction.guild.id, interaction.user.id).catch(() => null);

  if (robloxResult) {
    // Dock has them linked, but we haven't saved/confirmed it on our side yet.
    return showConfirmScreen(interaction, robloxResult.robloxId);
  }

  return startVerificationSession(interaction);
}

/**
 * Handles the "Check Status" button - polls the session once (short wait).
 * On success this shows the Confirm/Change screen rather than finalizing
 * immediately, so nothing is written until the user explicitly confirms.
 */
async function handleVerifyCheckStatus(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const sid = interaction.customId.replace('roblox_verify_check_', '');

  let statusData;
  try {
    statusData = await getVerificationSessionStatus(interaction.guild.id, sid, 10); // short poll, keeps the interaction snappy
  } catch (err) {
    return interaction.editReply({
      components: [buildStatusContainer({
        title: '<a:xmark:1482372774684000306> Check Failed',
        body: `Could not check verification status: \`${err.message}\`. Try again shortly.`,
        accentColor: 0xED4245
      })],
      flags: MessageFlags.IsComponentsV2
    });
  }

  if (statusData?.result?.robloxId) {
    return showConfirmScreen(interaction, statusData.result.robloxId);
  }

  const state = statusData?.status || 'pending';
  const stateMessages = {
    pending: `Still waiting for you to complete verification on Dock's page. Click **Verify Account** on the previous message, finish there, then click **Check Status** again.`,
    expired: `That verification link expired. Click **Verify now** on the panel again to get a fresh one.`,
    cancelled: `That verification session was cancelled. Click **Verify now** on the panel again to start over.`
  };

  return interaction.editReply({
    components: [buildStatusContainer({
      title: '<:shield1:1515840442023805089> Not Finished Yet',
      body: stateMessages[state] || stateMessages.pending,
      accentColor: 0xE67E22
    })],
    flags: MessageFlags.IsComponentsV2
  });
}

/**
 * Handles a click on "Confirm" from either the Confirm/Change screen or the
 * Current Linked Account panel. This is the only path that leads into
 * finalizeVerification() - the single place where roles/nickname/DB/log
 * actually get written.
 *
 * There's nothing left to do after this, so it closes out with a simple
 * done message instead of re-showing the full account panel (which just
 * looked like the verification was looping / sending itself again).
 */
async function handleVerifyConfirm(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const robloxId = interaction.customId.replace('roblox_verify_confirm_', '');
  if (!robloxId) {
    return interaction.editReply({
      components: [buildStatusContainer({
        title: '<a:xmark:1482372774684000306> Verification Failed',
        body: `Missing Roblox ID on confirm - try clicking **Verify now** again.`,
        accentColor: 0xED4245
      })],
      flags: MessageFlags.IsComponentsV2
    });
  }

  const finalized = await finalizeVerification(interaction, robloxId);

  if (finalized?.held) {
    return interaction.editReply({
      components: [buildStatusContainer({
        title: '<:hazard:1516053028258451456> Verification Held',
        body: `Your verification is on hold for a quick staff review because this Roblox account is also linked to another Discord account we have on record. We've DM'd you - no action needed.`,
        accentColor: 0xFEE75C
      })],
      flags: MessageFlags.IsComponentsV2
    });
  }

  return interaction.editReply({
    components: [buildStatusContainer({
      title: '<a:checkmark:1482036290022015014> Verification Complete',
      body: `You're all set - your roles are up to date.`,
      accentColor: 0x57F287
    })],
    flags: MessageFlags.IsComponentsV2
  });
}

/**
 * Alt-detection hold check (settings.verifyHoldAlt, toggled from the
 * dashboard's Verified Members tab): if this Roblox account is already
 * linked to a blacklisted/banned Discord account, the verification is
 * held for staff review instead of granting the Verified role.
 */
async function altHoldCheck(guildId, discordId, robloxId) {
  const cfg = await getGuildConfig(guildId).catch(() => null);
  if (!cfg?.settings?.verifyHoldAlt) return { held: false };
  const siblings = await Verification.find({ robloxId: String(robloxId), discordId: { $ne: discordId } }).select('discordId').lean().catch(() => []);
  if (!siblings?.length) return { held: false };
  const ids = siblings.map((s) => String(s.discordId));
  const [sb, tb, mc] = await Promise.all([
    StaffBlacklist.find({ guildId, discordId: { $in: ids }, active: true }).select('discordId').lean().catch(() => []),
    TicketBlacklist.find({ guildId, discordId: { $in: ids } }).select('discordId').lean().catch(() => []),
    ModCase.find({ guildId, userId: { $in: ids }, action: 'ban' }).select('userId').lean().catch(() => []),
  ]);
  const bannedIds = [...new Set([...(sb || []).map((x) => String(x.discordId)), ...(tb || []).map((x) => String(x.discordId)), ...(mc || []).map((x) => String(x.userId))])];
  if (!bannedIds.length) return { held: false };
  return { held: true, siblings: ids, bannedIds };
}

/**
 * Actually swaps roles, sets the nickname, logs to DB + channel.
 * Only ever called after the user has pressed Confirm.
 */
async function finalizeVerification(interaction, robloxId) {
  const guild = interaction.guild;
  const member = interaction.member;

  const hold = await altHoldCheck(guild.id, interaction.user.id, robloxId).catch(() => null);
  if (hold?.held) {
    await Verification.findOneAndUpdate(
      { discordId: interaction.user.id },
      { discordId: interaction.user.id, robloxId, verifiedAt: new Date() },
      { upsert: true }
    ).catch(() => null);
    const heldUsername = await fetchRobloxUsername(robloxId);
    const logChannel = await guild.channels.fetch(VERIFICATION_LOG_CHANNEL_ID).catch(() => null);
    if (logChannel) {
      const holdContainer = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <:hazard:1516053028258451456> Verification HELD - possible alt\n` +
            `> **Discord User:** ${interaction.user.toString()} (\`${interaction.user.id}\`)\n` +
            `> **Roblox ID:** \`${robloxId}\`${heldUsername ? ` (\`${heldUsername}\`)` : ''}\n` +
            `> **Linked banned account(s):** ${hold.bannedIds.map((x) => `<@${x}>`).join(', ')}\n` +
            `> **Also linked to this Roblox:** ${hold.siblings.map((x) => `<@${x}>`).join(', ') || '-'}\n` +
            `> The Verified role was **not** granted. Check the dossier / Verified Members tab, then re-run verification manually if cleared.`
          )
        );
      await logChannel.send({ components: [holdContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
    }
    await interaction.user.send({
      components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `Your verification is on hold for a quick staff review because this Roblox account is also linked to another Discord account on our records. A staff member will follow up - no action needed.`))],
      flags: MessageFlags.IsComponentsV2,
    }).catch(() => null);
    return { held: true, siblings: hold.siblings, bannedIds: hold.bannedIds };
  }

  const roleResults = [];
  if (member.roles.cache.has(UNVERIFIED_ROLE_ID)) {
    await member.roles.remove(UNVERIFIED_ROLE_ID).then(() => roleResults.push('Unverified role removed')).catch(err => roleResults.push(`Failed to remove unverified role: ${err.message}`));
  }
  await member.roles.add(VERIFIED_ROLE_ID).then(() => roleResults.push('Verified role added')).catch(err => roleResults.push(`Failed to add verified role: ${err.message}`));

  const robloxUsername = await fetchRobloxUsername(robloxId);
  let nicknameResult = 'Skipped (could not resolve Roblox username)';
  if (robloxUsername) {
    nicknameResult = await member.setNickname(robloxUsername)
      .then(() => `Nickname set to "${robloxUsername}"`)
      .catch(err => `Failed to set nickname: ${err.message}`);
  }

  await Verification.findOneAndUpdate(
    { discordId: interaction.user.id },
    { discordId: interaction.user.id, robloxId, verifiedAt: new Date() },
    { upsert: true }
  ).catch(() => null);

  // Alt-account signal: same Roblox account already linked to other Discords.
  const altMatches = await Verification.find({ robloxId: String(robloxId), discordId: { $ne: interaction.user.id } }).select('discordId').lean().catch(() => []);

  const logChannel = await guild.channels.fetch(VERIFICATION_LOG_CHANNEL_ID).catch(() => null);
  if (logChannel) {
    const logContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### <a:checkmark:1482036290022015014> Roblox Verification Complete\n` +
          `> **Discord User:** ${interaction.user.toString()} (\`${interaction.user.id}\`)\n` +
          `> **Roblox ID:** \`${robloxId}\`${robloxUsername ? ` (\`${robloxUsername}\`)` : ''}\n` +
          `> **Roles:** ${roleResults.join(', ')}\n` +
          `> **Nickname:** ${nicknameResult}${altMatches.length ? `\n> **Possible alt:** this Roblox account is also linked to ${altMatches.map((m) => `<@${m.discordId}>`).join(', ')} - please review.` : ''}`
        )
      );
    await logChannel.send({ components: [logContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
  }

  return { roleResults, robloxUsername, nicknameResult };
}

/**
 * Shows the "Roblox Verification / Current Linked Account" panel, matching
 * the reference layout: account info + Confirm + Change Account buttons.
 *
 * Confirm is here (not just on the fresh-discovery Confirm/Change screen)
 * because a DB record existing doesn't guarantee the member currently holds
 * the verified role - they may have rejoined, had roles stripped by another
 * tool, etc. Confirm re-runs finalizeVerification() against the *currently
 * displayed* robloxId, which safely re-applies roles/nickname/log without
 * needing to touch Dock again. It reuses the exact same
 * `roblox_verify_confirm_<robloxId>` handler as the fresh-discovery screen.
 */
async function sendCurrentAccountPanel(interaction, robloxId) {
  const robloxUsername = await fetchRobloxUsername(robloxId);

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:shield1:1515840442023805089> Roblox Verification`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `**Current Linked Account:** ${robloxUsername ? `**${robloxUsername}**` : 'Unknown username'} (\`${robloxId}\`)\n\n` +
        `If this looks correct, press **Confirm** to make sure your roles are up to date. ` +
        `If you need to switch to a different Roblox account, use **Change Account** below.`
      )
    )
    .addActionRowComponents(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`roblox_verify_confirm_${robloxId}`)
          .setLabel('Confirm')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId('roblox_verify_change')
          .setLabel('Change Account')
          .setStyle(ButtonStyle.Secondary)
      )
    );

  return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

/**
 * Handles the "Change Account" button - always starts a fresh hosted
 * session so they can properly re-link a different Roblox account. This
 * still flows back through the Confirm/Change screen once Dock reports
 * a result, so a re-link is never written silently either.
 */
async function handleVerifyChange(interaction) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  return startVerificationSession(interaction);
}

module.exports = {
  buildVerificationPanel,
  handleVerifyButton,
  handleVerifyChange,
  handleVerifyCheckStatus,
  handleVerifyConfirm,
  UNVERIFIED_ROLE_ID,
  VERIFIED_ROLE_ID,
  PANEL_POST_ROLE_IDS_SOURCE
};
