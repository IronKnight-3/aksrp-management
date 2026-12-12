const {
  SlashCommandBuilder,
  MessageFlags,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  SeparatorSpacingSize
} = require('discord.js');
const {
  ContainerBuilder,
  TextDisplayBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  SeparatorBuilder,
  SectionBuilder,
  ThumbnailBuilder
} = require('@discordjs/builders');
const ModCase = require('../models/ModCase');
const MessageStats = require('../models/MessageStats');
const { requireConfiguredRole } = require('../utils/permissions');
const { getRoleTier, getChannelId } = require('../utils/guildConfig');

const BAN_REQUEST_CHANNEL_ID = '1502006601043673259';
const ROLES_PER_PAGE = 15;

// Builds the ephemeral "Detailed Info" panel for a target user.
// page 0 = overview (id, dates, message count, role count)
// page 1+ = paginated list of roles held
async function buildDetailContainer(guild, targetId, requestedPage) {
  const member = await guild.members.fetch(targetId).catch(() => null);
  const user = member?.user || await guild.client.users.fetch(targetId).catch(() => null);

  if (!user) {
    return new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> User Not Found\nThis user could not be resolved (ID: \`${targetId}\`).`)
      );
  }

  const accountCreatedUnix = Math.floor(user.createdTimestamp / 1000);
  const joinedUnix = member?.joinedTimestamp ? Math.floor(member.joinedTimestamp / 1000) : null;

  const roles = member
    ? [...member.roles.cache.filter(r => r.id !== guild.id).values()].sort((a, b) => b.position - a.position)
    : [];

  let messageCount = 0;
  try {
    const stats = await MessageStats.findOne({ userId: targetId, guildId: guild.id });
    messageCount = stats?.count || 0;
  } catch {
    messageCount = 0;
  }

  const roleChunks = [];
  for (let i = 0; i < roles.length; i += ROLES_PER_PAGE) {
    roleChunks.push(roles.slice(i, i + ROLES_PER_PAGE));
  }

  // Page 0 is always the overview. Only add role pages if the member has any.
  const totalPages = 1 + roleChunks.length;
  const page = Math.min(Math.max(requestedPage, 0), totalPages - 1);

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`# <:document:1515840428996562946> Detailed User Info`)
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`-# ${user.tag} — <@${user.id}>`)
    )
    .addSeparatorComponents(
      new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
    );

  if (page === 0) {
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `> **User ID:** \`${user.id}\`\n` +
        `> **Account Created:** <t:${accountCreatedUnix}:D> (<t:${accountCreatedUnix}:R>)\n` +
        `> **Joined Server:** ${joinedUnix ? `<t:${joinedUnix}:D> (<t:${joinedUnix}:R>)` : 'Not currently in this server'}\n` +
        `> **Messages Tracked:** \`${messageCount.toLocaleString()}\`\n` +
        `> **Roles Held:** \`${roles.length}\``
      )
    );
  } else {
    const chunk = roleChunks[page - 1] || [];
    container.addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        chunk.length > 0
          ? chunk.map(r => `<@&${r.id}>`).join('\n')
          : '*No roles to display.*'
      )
    );
  }

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
  );

  const navRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`ban_detail_page_${targetId}_${page - 1}`)
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page <= 0),
    new ButtonBuilder()
      .setCustomId('ban_detail_page_indicator')
      .setLabel(`Page ${page + 1}/${totalPages} — ${page === 0 ? 'Overview' : 'Roles'}`)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    new ButtonBuilder()
      .setCustomId(`ban_detail_page_${targetId}_${page + 1}`)
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(page >= totalPages - 1)
  );

  container.addActionRowComponents(navRow);

  return container;
}

module.exports = {
  buildDetailContainer,

  data: new SlashCommandBuilder()
    .setName('ban-request')
    .setDescription('Submit a user ban request with image proof to management.')
    .addUserOption(option => option.setName('target').setDescription('The user to request a ban for').setRequired(true))
    .addStringOption(option => option.setName('reason').setDescription('Reason for the ban request').setRequired(true))
    .addAttachmentOption(option => option.setName('evidence').setDescription('Upload evidence screenshot (.png proof)').setRequired(true)),

  async execute(interaction) {
    // Per-guild configurable (see /config) — submitting a ban request is a
    // moderationRoles-tier action; approving/denying it (handled in
    // index.js) is highModRoles-tier.
    if (!(await requireConfiguredRole(interaction, 'moderationRoles'))) return;

    // Defer reply immediately to handle longer verification processes safely
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const targetUser = interaction.options.getUser('target');
    const reason = interaction.options.getString('reason');
    const evidence = interaction.options.getAttachment('evidence');
    const caseId = Math.random().toString(36).substring(2, 9).toUpperCase();

    // Enforcement: Validate attachment presence and type
    if (!evidence || !evidence.contentType || !evidence.contentType.startsWith('image/')) {
      const invalidFileLayout = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <a:xmark:1482372774684000306> Submission Denied\nYou must attach an image file (.png/.jpg) as evidence screenshot proof.`
          )
        );
      return await interaction.followUp({ components: [invalidFileLayout], flags: MessageFlags.IsComponentsV2 });
    }

    const banRequestChannelId = await getChannelId(interaction.guild.id, 'banRequestChannel');
    const targetPipelineChannel = banRequestChannelId ? await interaction.guild.channels.fetch(banRequestChannelId).catch(() => null) : null;
    if (!targetPipelineChannel) {
      const errorChannelLayout = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `### <a:xmark:1482372774684000306> Channel Not Configured\nNo ban request channel has been set for this server yet — a server admin needs to run \`/config channel-set key:Ban Request Channel\`.`
          )
        );
      return await interaction.followUp({ components: [errorChannelLayout], flags: MessageFlags.IsComponentsV2 });
    }

    // Save entry securely to Database
    await ModCase.create({
      userId: targetUser.id,
      caseId: caseId,
      action: 'ban-request',
      reason: reason,
      timestamp: new Date()
    }).catch(err => console.error('DB Error saving ban request case:', err));

    // Pull basic info about the user being requested for a ban, so reviewers
    // don't have to look them up separately before deciding.
    const targetMember = await interaction.guild.members.fetch(targetUser.id).catch(() => null);

    const accountCreatedUnix = Math.floor(targetUser.createdTimestamp / 1000);
    const joinedUnix = targetMember?.joinedTimestamp ? Math.floor(targetMember.joinedTimestamp / 1000) : null;
    const roleCount = targetMember ? Math.max(targetMember.roles.cache.size - 1, 0) : null; // exclude @everyone

    // Two Sections stacked with no separator between them so the avatar and
    // the button both sit in the same right-hand column, one above the
    // other — a Section only supports a single accessory, so this is split
    // into two rather than trying to cram both into one.
    const targetAvatarSection = new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**<:members:1509563971190001764> ${targetUser.tag}** — <@${targetUser.id}> (\`${targetUser.id}\`)`
        )
      )
      .setThumbnailAccessory(
        new ThumbnailBuilder().setURL(targetUser.displayAvatarURL({ extension: 'png', size: 256 }))
      );

    const targetInfoSection = new SectionBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Account Created:** <t:${accountCreatedUnix}:D> (<t:${accountCreatedUnix}:R>)\n` +
          `> **Joined Server:** ${joinedUnix ? `<t:${joinedUnix}:D> (<t:${joinedUnix}:R>)` : 'Not currently in this server'}\n` +
          `> **Roles Held:** ${roleCount !== null ? `\`${roleCount}\`` : 'Unknown'}`
        )
      )
      .setButtonAccessory(
        new ButtonBuilder()
          .setCustomId(`ban_detail_open_${caseId}_${targetUser.id}`)
          .setLabel('Detailed Info')
          .setStyle(ButtonStyle.Secondary)
      );

    // Control buttons — nested directly inside the container itself, rather
    // than as a separate top-level component, so they read as part of the
    // same panel instead of a bolted-on afterthought.
    const controlButtons = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ban_req_approve_${caseId}_${targetUser.id}`).setLabel('Approve Ban').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`ban_req_deny_${caseId}_${targetUser.id}`).setLabel('Deny Request').setStyle(ButtonStyle.Danger)
    );

    const approvalRoleIds = await getRoleTier(interaction.guild.id, 'highModRoles');
    const pipelineLayout = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <:hazard:1516053028258451456> Pending Ban Request`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# CC: ${approvalRoleIds.length ? approvalRoleIds.map(id => `<@&${id}>`).join(' ') : '*(no High Mod role configured — run /config role-add)*'}`)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`-# Awaiting management review — approving or denying will ask for a final written reason.`)
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addSectionComponents(targetAvatarSection, targetInfoSection)
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **<:staff:1535976101682090005> Requested By:** <@${interaction.user.id}>\n` +
          `> **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` +
          `> **<:document:1515840428996562946> Submitted Reason:** ${reason}`
        )
      )
      .addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(
          new MediaGalleryItemBuilder().setURL(evidence.url)
        )
      )
      .addSeparatorComponents(
        new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
      )
      .addActionRowComponents(controlButtons);

    // Send layout structure downstream natively
    await targetPipelineChannel.send({
      components: [pipelineLayout],
      flags: MessageFlags.IsComponentsV2
    }).catch(() => null);

    // Success message for the executing staff member
    const confirmReceiptLayout = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### <a:checkmark:1482036290022015014> Submission Complete\nBan request for <@${targetUser.id}> along with its evidence file was routed to ${targetPipelineChannel}.`
        )
      );

    await interaction.followUp({ components: [confirmReceiptLayout], flags: MessageFlags.IsComponentsV2 });
  }
};