const {
  ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  StringSelectMenuBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
  ChannelType, PermissionFlagsBits, MessageFlags, AttachmentBuilder, FileBuilder, 
  MediaGalleryBuilder, MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize
} = require('discord.js');

const { join } = require('path');
const { existsSync } = require('fs');

const Ticket = require('../models/Ticket');
const TicketCounter = require('../models/TicketCounter');
const TicketBlacklist = require('../models/TicketBlacklist');
const Verification = require('../models/Verification');
// Defensive: older erlcPunishments copies don't export this helper -
// a missing profile-link builder must never kill ticket opening.
// Resolved lazily at call time, NOT captured at load: tickets sits in a
// require cycle (infractions -> tickets -> erlcPunishments), so reading
// .buildRobloxProfileLink during load hit partially-initialized exports
// (Node circular-dependency warning + permanently-undefined capture).
const _erlcPunishments = (() => { try { return require('./erlcPunishments'); } catch { return {}; } })();
function buildRobloxProfileLink(robloxId) {
  const fn = _erlcPunishments.buildRobloxProfileLink;
  if (typeof fn === 'function') return fn(robloxId);
  return robloxId ? `https://www.roblox.com/users/${robloxId}/profile` : null;
}
const { resolveRobloxId } = require('./erlc');

const PANEL_CHANNEL_ID = '1459609015809085492';
const TICKET_LOG_CHANNEL_ID = '1459609025783136393';
const MAX_OPEN_TICKETS_PER_USER = 2;
const AUTO_CLOSE_INACTIVITY_MS = 3 * 24 * 60 * 60 * 1000; 
const CLOSE_DELAY_MS = 10000; 

const USE_CDN_BANNERS = true;

const PANEL_TOP_BANNER_FILE = join(__dirname, '..', 'assets', 'banners', 'top-assistance.png');
const PANEL_BOTTOM_BANNER_FILE = join(__dirname, '..', 'assets', 'banners', 'bottom-arkansas.png');
const PANEL_TOP_BANNER_NAME = 'top-assistance.png';
const PANEL_BOTTOM_BANNER_NAME = 'bottom-arkansas.png';

const PANEL_TOP_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576678521328107580/Arkansas-assistance.png?ex=6b0dcbcc&is=6b0c7a4c&hm=00d315a6be8ac12ed5b49d927f7bdb3fbd1f386ab67a6194f81f457838443d8e';
const PANEL_BOTTOM_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';

const TICKET_TYPES = {
  general: {
    label: 'General Support',
    emoji: '<:cmgt:1516048706707914903>',
    description: 'General support for everyday questions',
    categoryId: '1459609024507940971',
    roleId: '1482029595703378031',
    andAbove: true,
    namePrefix: 'general',
    aiFirst: true
  },
  highrank: {
    label: 'High Rank Support',
    emoji: '<:staff:1535976101682090005>',
    description: 'Report Staff here appeal moderation actions and more.',
    categoryId: '1459609024507940970',
    roleId: '1482033963781325002',
    andAbove: true,
    namePrefix: 'highrank'
  },
  partnership: {
    label: 'Partnership Requests',
    emoji: '<:partnerships:1516048354449031281>',
    description: 'Request to partner with Arkansas State Roleplay.',
    categoryId: '1482034836838420683',
    roleId: '1482026339790754085',
    andAbove: false,
    namePrefix: 'partner'
  },
  management: {
    label: 'Management Support',
    emoji: '<:shield1:1515840442023805089>',
    description: 'Reporting High Ranks, important questions and reporting Bugs',
    categoryId: '1459609024507940967',
    roleId: '1482035269480747250',
    andAbove: true,
    namePrefix: 'management'
  },
  directive: {
    label: 'Directive Support',
    emoji: '<:directive:1516048006699548794>',
    description: 'Highest form of Support you can get, emergencies only.',
    categoryId: '1482032532445986926',
    roleId: '1482023429719724225',
    andAbove: true,
    namePrefix: 'directive'
  },
  ingamereports: {
    label: 'Ingame Reports',
    emoji: '<:shield:1509567078250582056>',
    description: 'Follow-up ticket for an in-game player report, opened by staff from the report card',
    categoryId: '1459609024507940971', // shares the General Support category until a dedicated one exists
    roleId: '1459609014865236034', // Staff Team (base staff role) and above can claim/close
    andAbove: true,
    namePrefix: 'ingame-report',
    panelHidden: true, // not on the public panel - opened only from player-report cards (buttons/report.js)
    quietMentions: true // opening message must not ping the whole Staff Team role
  }
};

const activeTicketChannelIds = new Set();

function isTicketChannel(channelId) {
  return activeTicketChannelIds.has(channelId);
}

async function loadActiveTicketChannels(guildId) {
  const open = await Ticket.find({ guildId, status: { $in: ['open', 'claimed'] } }, 'channelId');
  activeTicketChannelIds.clear();
  for (const t of open) activeTicketChannelIds.add(t.channelId);
  console.log(`[Tickets] Loaded ${activeTicketChannelIds.size} active ticket channel(s) into memory.`);
}

async function bumpActivity(guildId, channelId) {
  if (!isTicketChannel(channelId)) return;
  await Ticket.updateOne(
    { guildId, channelId, status: { $in: ['open', 'claimed'] } },
    { $set: { lastActivityAt: new Date() } }
  ).catch(err => console.error('[Tickets] Failed to bump activity timestamp:', err.message));
}

function slugify(str) {
  return (str || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'user';
}

function buildChannelName(prefix, username, number) {
  return `${prefix}-${slugify(username)}-${String(number).padStart(4, '0')}`;
}

async function getNextTicketNumber(guildId) {
  const counter = await TicketCounter.findOneAndUpdate(
    { guildId },
    { $inc: { seq: 1 } },
    { upsert: true, new: true }
  );
  return counter.seq;
}

function getEligibleRoleIds(guild, typeKey) {
  const type = TICKET_TYPES[typeKey];
  if (!type) return [];
  if (!type.andAbove) return [type.roleId];

  const baseRole = guild.roles.cache.get(type.roleId);
  if (!baseRole) return [type.roleId];

  return guild.roles.cache
    .filter(r => r.id !== guild.id && r.position >= baseRole.position)
    .map(r => r.id);
}

function hasTicketAccess(member, typeKey) {
  if (member.id === member.guild.ownerId) return true;
  const type = TICKET_TYPES[typeKey];
  if (!type) return false;
  if (!type.andAbove) return member.roles.cache.has(type.roleId);

  const role = member.guild.roles.cache.get(type.roleId);
  if (!role) return false;
  return member.roles.highest.position >= role.position;
}

function parseEmojiTag(tag) {
  const match = (tag || '').match(/^<(a)?:([a-zA-Z0-9_]+):(\d+)>$/);
  if (!match) return undefined;
  return { animated: !!match[1], name: match[2], id: match[3] };
}

function buildTicketSelectMenu(state = {}) {
  const disabledTypes = Array.isArray(state.disabledTypes) ? state.disabledTypes : [];
  const isDisabled = (key) => state.systemDisabled === true || disabledTypes.includes(key);
  return new StringSelectMenuBuilder()
    .setCustomId('ticket_panel_select')
    .setPlaceholder('Select a ticket type...')
    .addOptions(Object.entries(TICKET_TYPES).filter(([, type]) => !type.panelHidden).map(([key, type]) => {
      const dis = isDisabled(key);
      return {
        label: dis ? `${type.label} (Disabled)` : type.label,
        description: dis ? 'This ticket type is currently disabled.' : type.description,
        value: key,
        emoji: parseEmojiTag(type.emoji)
      };
    }));
}

function buildPanelBannerFiles() {
  return [
    new AttachmentBuilder(PANEL_TOP_BANNER_FILE, { name: PANEL_TOP_BANNER_NAME }),
    new AttachmentBuilder(PANEL_BOTTOM_BANNER_FILE, { name: PANEL_BOTTOM_BANNER_NAME })
  ];
}

async function buildPanelContainer(guild) {
  const { getTemplate } = require('./guildConfig');
  const { applyTemplateVars } = require('./templates');
  const t = (await getTemplate(guild?.id, 'ticketPanel')) || {};
  const v = text => applyTemplateVars(text, guild);

  let topBannerUrl;
  let bottomBannerUrl;
  let bannerFiles;

  if (USE_CDN_BANNERS) {
    topBannerUrl = PANEL_TOP_BANNER_URL; 
    bottomBannerUrl = PANEL_BOTTOM_BANNER_URL;
    bannerFiles = [];
  } else {
    topBannerUrl = `attachment://${PANEL_TOP_BANNER_NAME}`;
    bottomBannerUrl = `attachment://${PANEL_BOTTOM_BANNER_NAME}`;
    bannerFiles = buildPanelBannerFiles();
  }

  const heading = t.heading || '## Support Center';
  const welcomeText = t.welcomeText || 'Welcome to the support center. Please select a category below.';
  const supportInfoText = t.supportInfoText || 'Select the ticket type that best fits your needs.';
  const guidelinesText = t.guidelinesText || '- Do not ping staff.\n- Be patient.\n- Provide as much detail as possible.';

  // Bot Control (dashboard): mark disabled ticket types ON the panel so
  // members see they're unavailable before picking them.
  let control = null;
  try { control = await require('./botControl').getBotControl(guild.id); } catch {}
  const disabledTypes = Array.isArray(control?.disabledTicketTypes) ? control.disabledTicketTypes : [];
  const systemDisabled = Array.isArray(control?.disabledSystems) && control.disabledSystems.includes('tickets');

  const container = new ContainerBuilder()
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(topBannerUrl))
    )
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${v(heading)}\n\n${v(welcomeText)}`
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### Support Info: \n\n` +
      `> ${'<:divider_White:1482034782891147435>'.repeat(15)}\n` +
      v(supportInfoText)
    ));
  if (systemDisabled) {
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(
      '### Tickets Disabled\n> The ticket system is currently **disabled**. Please check back later.'
    ));
  }
  container.addActionRowComponents(new ActionRowBuilder().addComponents(buildTicketSelectMenu({ disabledTypes, systemDisabled })))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### Support Guidelines: \n${v(guidelinesText)}`
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bottomBannerUrl))
    );;
  return { container, files: bannerFiles };
}

if (!USE_CDN_BANNERS) {
  for (const file of [PANEL_TOP_BANNER_FILE, PANEL_BOTTOM_BANNER_FILE]) {
    if (!existsSync(file)) console.error(`[Tickets] Missing banner file: ${file} - the panel will fail to send.`);
  }
}

function buildOpenModal(typeKey) {
  const type = TICKET_TYPES[typeKey];
  const modal = new ModalBuilder().setCustomId(`ticket_openmodal_${typeKey}`).setTitle(type.label.slice(0, 45));

  if (typeKey === 'partnership') {
    const adInput = new TextInputBuilder()
      .setCustomId('advertisement')
      .setLabel("Your server's advertisement")
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(1000);
    const countInput = new TextInputBuilder()
      .setCustomId('memberCount')
      .setLabel("Your server's member count")
      .setStyle(TextInputStyle.Short)
      .setRequired(true)
      .setMaxLength(20);
    modal.addComponents(
      new ActionRowBuilder().addComponents(adInput),
      new ActionRowBuilder().addComponents(countInput)
    );
  } else {
    const descInput = new TextInputBuilder()
      .setCustomId('description')
      .setLabel('Briefly describe your issue')
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true)
      .setMaxLength(1000);
    modal.addComponents(new ActionRowBuilder().addComponents(descInput));
  }

  return modal;
}

function buildStatusLine(ticket) {
  if (ticket.status === 'claimed') return `<a:checkmark:1482036290022015014> **Claimed by <@${ticket.claimedBy}>**`;
  const type = TICKET_TYPES[ticket.typeKey];
  return `${type?.emoji || ''} **Awaiting claim**`;
}

// Layered opening-send: a rejected payload (long user text >4000 chars
// in one TextDisplay, a stale button emoji, etc.) must NEVER leave a
// ticket channel with no opening message. Each tier logs the real
// Discord error so the cause is visible in the host console.
async function sendOpeningMessage(channel, ticket, member, type, robloxLine) {
  const mentions = type.aiFirst
    ? { users: [member.id] }
    : { roles: type.quietMentions ? [] : type.roleId ? [type.roleId] : [], users: [member.id] };
  const attempts = [
    () => channel.send({ components: [buildOpeningContainer(ticket, member, type, robloxLine)], flags: MessageFlags.IsComponentsV2, allowedMentions: mentions }),
    () => channel.send({ components: [buildOpeningContainer(ticket, member, type, robloxLine, { noButtons: true })], flags: MessageFlags.IsComponentsV2, allowedMentions: mentions }),
    () => channel.send({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`## ${type.label}\n<@${member.id}> - your ticket has been opened. Please be patient while staff respond.\n-# Ticket #${ticket.ticketNumber}`))], flags: MessageFlags.IsComponentsV2, allowedMentions: mentions }),
    () => channel.send({ content: `## ${type.label}\n<@${member.id}> - your ticket has been opened. Please be patient while staff respond.\n-# Ticket #${ticket.ticketNumber}`, allowedMentions: mentions }),
  ];
  for (let i = 0; i < attempts.length; i++) {
    try { return await attempts[i](); }
    catch (e) { console.error(`[Tickets] opening message attempt ${i + 1} failed:`, e?.message, '| code:', e?.code ?? 'n/a'); }
  }
  return null;
}

function buildOpeningContainer(ticket, member, type, robloxLine, opts = {}) {
  const clip = (v) => String(v ?? '').slice(0, 1500);
  const inquiryLines = ticket.ticketPurpose
    ? `> - <:folder:1509564562322751719> Purpose: ${clip(ticket.ticketPurpose)}`
    : ticket.restrictedOpener
    ? `> - <:folder:1509564562322751719> Investigation: ${clip(ticket.modalAnswers?.description) || 'No description'}`
    : ticket.typeKey === 'partnership'
    ? `> - <:folder:1509564562322751719> Advertisement: ${clip(ticket.modalAnswers?.advertisement) || 'No ad'}\n> - Member Count: ${clip(ticket.modalAnswers?.memberCount) || 'Unknown'}`
    : `> - <:folder:1509564562322751719> Inquiry: ${clip(ticket.modalAnswers?.description) || 'No description'}`;

  const ccLine = (type.aiFirst || type.quietMentions)
    ? `-# CC: <@${member.id}>\n\n`
    : `-# CC: <@${member.id}> | <@&${type.roleId}>\n\n`;

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `## ${type.label}\n` +
      ccLine +
      (ticket.ticketPurpose
        ? `> <@${member.id}>, this private application support ticket is shared with the reviewer. Only staff can close it.`
        : ticket.restrictedOpener
        ? `> A staff investigation (Case #${ticket.infractionCase}) has been opened for <@${member.id}>. Please discuss anything regarding it here and remain respectful. Only staff can close this ticket.`
        : `> Thank you <@${member.id}> for reaching out to our support team! Please be patient while our staff is responding.`)
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### Information:\n` +
      `> - <:roblox:1509564878560690356> Roblox account: ${robloxLine}\n` +
      `> - <:members:1509563971190001764> Opened by: <@${member.id}>\n` +
      inquiryLines
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Ticket guidelines:**\n-# Violating these guidelines will lead to your ticket being closed.\n- Do not ping Staff\n- Be patient\n- Remain active within the ticket`
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(buildStatusLine(ticket)));

  if (!opts.noButtons) {
    for (const row of buildControlRows(ticket)) {
      container.addActionRowComponents(row);
    }
  }

  return container;
}

function buildControlRows(ticket) {
  const rows = [];

  if (ticket.status === 'open') {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket_claim_${ticket._id}`).setLabel('Claim').setStyle(ButtonStyle.Success).setEmoji({ id: '1515840442023805089', name: 'shield1' }),
      new ButtonBuilder().setCustomId(`ticket_close_${ticket._id}`).setLabel('Close').setStyle(ButtonStyle.Danger).setEmoji({ id: '1515840428996562946', name: 'document' }),
      new ButtonBuilder().setCustomId(`ticket_reqclose_${ticket._id}`).setLabel('Close request').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1509564562322751719', name: 'folder' })
    ));
  } else if (ticket.status === 'claimed') {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket_unclaim_${ticket._id}`).setLabel('Unclaim').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1515840442023805089', name: 'shield1' }),
      new ButtonBuilder().setCustomId(`ticket_speak_${ticket._id}`).setLabel('Request to Speak').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`ticket_close_${ticket._id}`).setLabel('Close').setStyle(ButtonStyle.Danger).setEmoji({ id: '1515840428996562946', name: 'document' }),
      new ButtonBuilder().setCustomId(`ticket_reqclose_${ticket._id}`).setLabel('Close request').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1509564562322751719', name: 'folder' })
    ));
  }

  return rows;
}

// Re-render a bot message's container: keep everything except the trailing
// status line + control rows, then append the fresh ones. Shared by the
// opening message and the escalation notice so a claim/unclaim updates both.
async function refreshTrackedMessage(channel, messageId, ticket) {
  const message = await channel.messages.fetch(messageId).catch(() => null);
  if (!message) return;
  const containerComponent = message.components?.[0];
  if (!containerComponent || containerComponent.type !== 17) return;
  const raw = containerComponent.toJSON();
  const children = [...(raw.components || [])];
  while (children.length && children[children.length - 1].type === 1) children.pop();
  // Only strip the trailing text display when it IS our status line - the
  // escalation notice's own text must survive refreshes.
  const last = children[children.length - 1];
  if (last && last.type === 10 && /(\*\*Claimed by |\*\*Awaiting claim\*\*)/.test(last.content || '')) children.pop();
  children.push({ type: 10, content: buildStatusLine(ticket) });
  const freshRows = buildControlRows(ticket).map(r => r.toJSON());
  const updatedContainer = { ...raw, components: [...children, ...freshRows] };
  await message.edit({ components: [updatedContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
}

async function refreshOpeningMessage(guild, ticket) {
  try {
    if (!ticket.openingMessageId && !ticket.escalatedMessageId) return;
    const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
    if (!channel) return;
    if (ticket.openingMessageId) await refreshTrackedMessage(channel, ticket.openingMessageId, ticket);
    if (ticket.escalatedMessageId) await refreshTrackedMessage(channel, ticket.escalatedMessageId, ticket);
  } catch (err) {
    console.error(`[Tickets] refreshOpeningMessage: unexpected fault for ticket #${ticket.ticketNumber}:`, err);
  }
}

async function buildBaseOverwrites(guild, typeKey, openerId) {
  const eligibleRoleIds = getEligibleRoleIds(guild, typeKey);
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: openerId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] }
  ];

  if (guild.members.me) {
    overwrites.push({
      id: guild.members.me.id,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.AttachFiles]
    });
  }

  for (const roleId of eligibleRoleIds) {
    overwrites.push({ id: roleId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] });
  }

  return overwrites;
}

async function logTicketEvent(guild, eventLabel, ticket, actor, { useStoredChannelName = false } = {}) {
  const channel = await guild.channels.fetch(TICKET_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;

  const actorName = actor.user?.tag || (await guild.members.fetch(actor.id).catch(() => null))?.user?.tag || actor.id;
  const type = TICKET_TYPES[ticket.typeKey];
  
  const channelLabel = useStoredChannelName
    ? (ticket.channelName ? `#${ticket.channelName}` : `channel ${ticket.channelId}`)
    : `<#${ticket.channelId}>`;
    
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `${type?.emoji || ''} Ticket **#${ticket.ticketNumber}** ${eventLabel} by ${actorName} - ${channelLabel}`
    ));

  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
}

async function openTicket(guild, member, typeKey, modalAnswers, options = {}) {
  const type = TICKET_TYPES[typeKey];
  if (!type) return { ok: false, error: 'Unknown ticket type.' };

  // Bot Control: refuse disabled ticket types (dashboard Administration).
  try {
    const { getBotControl } = require('./botControl');
    const control = await getBotControl(guild.id).catch(() => null);
    if (control && Array.isArray(control.disabledTicketTypes) && control.disabledTicketTypes.includes(typeKey)) {
      return { ok: false, error: 'This ticket type is currently disabled. Please choose another category.' };
    }
  } catch {}

  const blacklistEntry = options.bypassLimits ? null : await TicketBlacklist.findOne({ guildId: guild.id, discordId: member.id }).catch(() => null);
  if (blacklistEntry) {
    return { ok: false, error: `You are blacklisted from the ticket system.${blacklistEntry.reason ? ` Reason: ${blacklistEntry.reason}` : ''}` };
  }

  const openCount = options.bypassLimits ? 0 : await Ticket.countDocuments({ guildId: guild.id, openerId: member.id, status: { $in: ['open', 'claimed'] } });
  if (openCount >= MAX_OPEN_TICKETS_PER_USER) {
    return { ok: false, error: `You already have ${openCount} open ticket(s) - the max is ${MAX_OPEN_TICKETS_PER_USER}. Close one before opening another.` };
  }

  const category = guild.channels.cache.get(type.categoryId);
  if (!category) return { ok: false, error: 'That ticket category could not be found - contact an administrator.' };

  const ticketNumber = await getNextTicketNumber(guild.id);
  const channelName = buildChannelName(type.namePrefix, member.user.username, ticketNumber);
  const overwrites = await buildBaseOverwrites(guild, typeKey, member.id);
  
  for (const viewerId of options.extraViewerIds || []) {
    if (viewerId === member.id || overwrites.some(o => o.id === viewerId)) continue;
    overwrites.push({
      id: viewerId,
      allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory]
    });
  }

  let channel;
  try {
    channel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: type.categoryId,
      permissionOverwrites: overwrites,
      topic: `Ticket #${ticketNumber} - ${type.label} - opened by ${member.user.tag}`
    });
  } catch (err) {
    return { ok: false, error: 'Failed to create the ticket channel - contact an administrator.' };
  }

  const ticket = await Ticket.create({
    guildId: guild.id, ticketNumber, typeKey, channelId: channel.id, channelName,
    openerId: member.id, openerUsername: member.user.username,
    modalAnswers,
    restrictedOpener: !!options.restrictedOpener,
    ticketPurpose: options.ticketPurpose || null,
    infractionCase: options.infractionCase ?? null,
    extraViewerIds: options.extraViewerIds || []
  });
  activeTicketChannelIds.add(channel.id);

  const verification = await Verification.findOne({ discordId: member.id }).catch(() => null);
  let robloxLine = '*Not linked*';
  if (verification) {
    try {
      const resolved = await resolveRobloxId(verification.robloxId).catch(() => null);
      const displayName = resolved?.name || verification.robloxId;
      const profileUrl = buildRobloxProfileLink(verification.robloxId);
      robloxLine = profileUrl ? `[${displayName}](${profileUrl})` : String(displayName);
    } catch { robloxLine = String(verification.robloxId); }
  }

  const openingContainer = buildOpeningContainer(ticket, member, type, robloxLine);

  if (type.aiFirst) {
    ticket.aiResolutionPending = true;
    await ticket.save();
  }

  const sent = await sendOpeningMessage(channel, ticket, member, type, robloxLine);

  if (sent) {
    ticket.openingMessageId = sent.id;
    await ticket.save();
  }

  await logTicketEvent(guild, 'opened', ticket, member);

  return { ok: true, ticket, channel };
}

async function claimTicket(guild, ticketId, staffId) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket) return { ok: false, error: 'Ticket not found.' };
  if (ticket.status === 'closed') return { ok: false, error: 'This ticket is already closed.' };
  if (ticket.status === 'claimed') return { ok: false, error: `Already claimed by <@${ticket.claimedBy}>.` };

  ticket.status = 'claimed';
  ticket.claimedBy = staffId;
  ticket.claimedAt = new Date();
  await ticket.save();

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (channel) {
    const eligibleRoleIds = getEligibleRoleIds(guild, ticket.typeKey);
    const baseOverwrites = await buildBaseOverwrites(guild, ticket.typeKey, ticket.openerId);
    const claimedOverwrites = baseOverwrites.map(o => {
      if (eligibleRoleIds.includes(o.id)) {
        return { id: o.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles], deny: [PermissionFlagsBits.SendMessages] };
      }
      return o;
    });
    claimedOverwrites.push({ id: staffId, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] });

    await channel.permissionOverwrites.set(claimedOverwrites).catch(() => null);

    const claimedAtUnix = Math.floor(ticket.claimedAt.getTime() / 1000);
    const claimAnnouncement = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `<a:checkmark:1482036290022015014> **<@${staffId}> claimed this ticket**\n-# <t:${claimedAtUnix}:F> (<t:${claimedAtUnix}:R>)`
      ));
    await channel.send({ components: [claimAnnouncement], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
  }

  await logTicketEvent(guild, 'claimed', ticket, { id: staffId });
  await refreshOpeningMessage(guild, ticket);
  return { ok: true, ticket };
}

async function unclaimTicket(guild, ticketId, staffId) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket) return { ok: false, error: 'Ticket not found.' };
  if (ticket.status !== 'claimed') return { ok: false, error: 'This ticket is not currently claimed.' };

  const unclaimedAt = new Date();

  ticket.status = 'open';
  ticket.claimedBy = null;
  ticket.claimedAt = null;
  ticket.grantedSpeakers = [];
  await ticket.save();

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (channel) {
    const overwrites = await buildBaseOverwrites(guild, ticket.typeKey, ticket.openerId);
    await channel.permissionOverwrites.set(overwrites).catch(() => null);

    const unclaimedAtUnix = Math.floor(unclaimedAt.getTime() / 1000);
    const unclaimAnnouncement = new ContainerBuilder()
      .addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `<a:xmark:1482372774684000306> **<@${staffId}> unclaimed this ticket**\n-# <t:${unclaimedAtUnix}:F> (<t:${unclaimedAtUnix}:R>)`
      ));
    await channel.send({ components: [unclaimAnnouncement], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
  }

  await logTicketEvent(guild, 'unclaimed', ticket, { id: staffId });
  await refreshOpeningMessage(guild, ticket);
  return { ok: true, ticket };
}

async function requestToSpeak(guild, ticketId, requesterId) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket) return { ok: false, error: 'Ticket not found.' };
  if (ticket.status !== 'claimed') return { ok: false, error: 'This ticket has not been claimed yet.' };
  if (ticket.claimedBy === requesterId) return { ok: false, error: 'You already have full access - you claimed this ticket.' };
  if (ticket.grantedSpeakers.includes(requesterId)) return { ok: false, error: 'You already have permission to speak in this ticket.' };

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) return { ok: false, error: 'Ticket channel not found.' };

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket_speakaccept_${ticket._id}_${requesterId}`).setLabel('Allow').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`ticket_speakdeny_${ticket._id}_${requesterId}`).setLabel('Deny').setStyle(ButtonStyle.Danger)
  );
  
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<@${ticket.claimedBy}> <:document:1515840428996562946> <@${requesterId}> is requesting permission to speak in this ticket.\n-# <@${ticket.claimedBy}>, allow or deny below.`
    ))
    .addActionRowComponents(row);

  await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { users: [ticket.claimedBy] }
  }).catch(() => null);

  return { ok: true };
}

async function resolveSpeakRequest(guild, ticketId, requesterId, approve) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket) return { ok: false, error: 'Ticket not found.' };

  if (approve) {
    if (!ticket.grantedSpeakers.includes(requesterId)) {
      ticket.grantedSpeakers.push(requesterId);
      await ticket.save();
    }
    const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
    if (channel) {
      await channel.permissionOverwrites.edit(requesterId, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true }).catch(() => null);
    }
  }

  return { ok: true, ticket };
}

async function generateTranscript(channel, ticket) {
  const allMessages = [];
  let lastId = null;

  for (let i = 0; i < 20; i++) {
    const batch = await channel.messages.fetch({ limit: 100, ...(lastId ? { before: lastId } : {}) }).catch(() => null);
    if (!batch || batch.size === 0) break;
    allMessages.push(...batch.values());
    lastId = batch.last().id;
    if (batch.size < 100) break;
  }
  allMessages.reverse();

  const type = TICKET_TYPES[ticket.typeKey];
  const lines = [
    `Ticket #${ticket.ticketNumber} - ${type?.label || ticket.typeKey}`,
    `Opened by: ${ticket.openerUsername} (${ticket.openerId})`,
    `Opened at: ${ticket.createdAt.toISOString()}`,
    `Closed at: ${new Date().toISOString()}`,
    '-'.repeat(60), ''
  ];
  for (const msg of allMessages) {
    lines.push(`[${msg.createdAt.toISOString()}] ${msg.author?.tag || 'Unknown'}: ${msg.content || '(no text content)'}`);
    for (const att of msg.attachments.values()) lines.push(`  [attachment: ${att.url}]`);
  }
  return lines.join('\n');
}

// NEW: AI Summary Generator
async function generateTicketSummary(transcript) {
  if (!process.env.GROQ_API_KEY) return 'AI Summary unavailable (no API key).';
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${process.env.GROQ_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        temperature: 0.3,
        messages: [
          { 
            role: 'system', 
            content: 'You are an AI assistant summarizing a Discord support ticket. Read the transcript and write a concise summary of the issue, the staff member\'s response/action, and the final outcome. Keep it between 2 to 5 sentences. Do not include formatting like bullet points, headers, or timestamps. Be professional and objective.' 
          },
          { role: 'user', content: `Transcript:\n${transcript.slice(0, 15000)}` } 
        ],
        max_tokens: 200
      })
    });
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() || 'Could not generate summary.';
  } catch (e) {
    console.error('[Tickets] AI Summary Error:', e);
    return 'Failed to generate summary due to an error.';
  }
}

async function postTranscriptToLog(guild, ticket, transcript, summary) {
  const channel = await guild.channels.fetch(TICKET_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;

  const type = TICKET_TYPES[ticket.typeKey];
  const attachment = new AttachmentBuilder(Buffer.from(transcript, 'utf-8'), { name: `ticket-${ticket.ticketNumber}-transcript.txt` });

  const [openerMember, claimerMember] = await Promise.all([
    guild.members.fetch(ticket.openerId).catch(() => null),
    ticket.claimedBy ? guild.members.fetch(ticket.claimedBy).catch(() => null) : Promise.resolve(null)
  ]);
  const openerName = openerMember?.user?.tag || ticket.openerUsername || ticket.openerId;
  const claimerName = claimerMember?.user?.tag || (ticket.claimedBy ? ticket.claimedBy : null);

  let closedByName;
  if (ticket.closedBy === 'auto') closedByName = '*Automatically (inactivity)*';
  else if (ticket.closedBy === 'ai') closedByName = '*AI Assistant (confirmed resolved by opener)*';
  else {
    const closerMember = await guild.members.fetch(ticket.closedBy).catch(() => null);
    closedByName = closerMember?.user?.tag || ticket.closedBy;
  }

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### <:document:1515840428996562946> Ticket #${ticket.ticketNumber} Closed\n` +
      `> **Type:** ${type?.emoji || ''} ${type?.label || ticket.typeKey}\n` +
      `> **Opened By:** ${openerName}\n` +
      `> **Claimed By:** ${claimerName || '*Unclaimed*'}\n` +
      `> **Closed By:** ${closedByName}` +
      (ticket.closeReason ? `\n> **Reason:** ${ticket.closeReason}` : '')
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**AI Summary:**\n${summary}`
    ));

  await channel.send({
    components: [container, new FileBuilder().setURL(`attachment://${attachment.name}`)],
    flags: MessageFlags.IsComponentsV2,
    files: [attachment],
    allowedMentions: { parse: [] }
  }).catch(() => null);
}

async function dmTranscriptOffer(client, ticket) {
  const user = await client.users.fetch(ticket.openerId).catch(() => null);
  if (!user) return;

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket_gettranscript_${ticket._id}`).setLabel('Send Me The Transcript').setStyle(ButtonStyle.Secondary)
  );
  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`<:document:1515840428996562946> Your ticket #${ticket.ticketNumber} has been closed. Want a copy of the transcript?`)
  ).addActionRowComponents(row);

  await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
}

async function sendTranscriptFile(client, ticketId, userId) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket || ticket.openerId !== userId) return { ok: false, error: 'That transcript is not available to you.' };
  if (!ticket.transcript) return { ok: false, error: 'No transcript was saved for this ticket.' };

  const user = await client.users.fetch(userId).catch(() => null);
  if (!user) return { ok: false, error: 'Could not reach you via DM.' };

  const attachment = new AttachmentBuilder(Buffer.from(ticket.transcript, 'utf-8'), { name: `ticket-${ticket.ticketNumber}-transcript.txt` });

  try {
    try {
      await user.send({
        components: [new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <:document:1515840428996562946> Ticket #${ticket.ticketNumber} transcript\nYour ticket transcript is attached below.`))
          .addFileComponents(new FileBuilder().setURL(`attachment://${attachment.name}`))],
        files: [attachment],
        flags: MessageFlags.IsComponentsV2,
      });
    } catch {
      await user.send({ content: `Transcript for ticket #${ticket.ticketNumber}:`, files: [attachment] });
    }
  } catch (err) {
    return { ok: false, error: 'Failed to send the file - check that your DMs are open.' };
  }

  ticket.transcriptDMed = true;
  await ticket.save();
  return { ok: true };
}

async function dmFeedbackPrompt(client, ticket) {
  const user = await client.users.fetch(ticket.openerId).catch(() => null);
  if (!user) return;

  const row = new ActionRowBuilder().addComponents(
    ...[1, 2, 3, 4, 5].map(n =>
      new ButtonBuilder().setCustomId(`ticket_rate_${ticket._id}_${n}`).setLabel(String(n)).setStyle(ButtonStyle.Secondary))
  );
  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`<:staff:1535976101682090005> How was your support experience for ticket #${ticket.ticketNumber}? Rate 1 (poor) to 5 (excellent).`)
  ).addActionRowComponents(row);

  await user.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
}

async function rateTicket(client, ticketId, userId, rating) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket || ticket.openerId !== userId) return { ok: false, error: 'That ticket rating is not available to you.' };
  if (ticket.rating !== null) return { ok: false, error: 'You already rated this ticket.' };

  ticket.rating = rating;
  ticket.ratedAt = new Date();
  await ticket.save();

  const guild = await client.guilds.fetch(ticket.guildId).catch(() => null);
  if (guild) {
    await logTicketEvent(guild, `rated ${rating}/5`, ticket, { id: userId }, { useStoredChannelName: true });
  }

  return { ok: true, ticket };
}

async function closeTicket(client, guild, ticketId, closedBy, reason = null) {
  const ticket = await Ticket.findById(ticketId);
  if (!ticket) return { ok: false, error: 'Ticket not found.' };
  if (ticket.status === 'closed') return { ok: false, error: 'This ticket is already closed.' };

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);

  let statusMessage = null;
  if (channel) {
    statusMessage = await channel.send({
      components: [new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent('<a:loading:1515849182207017020> **Archiving Ticket**')
      )],
      flags: MessageFlags.IsComponentsV2
    }).catch(() => null);
  }

  const transcript = channel ? await generateTranscript(channel, ticket) : '(channel was already gone)';
  const summary = channel ? await generateTicketSummary(transcript) : 'No summary available.';

  ticket.status = 'closed';
  ticket.closedAt = new Date();
  ticket.closedBy = closedBy;
  ticket.closeReason = reason;
  ticket.transcript = transcript;
  await ticket.save();
  activeTicketChannelIds.delete(ticket.channelId);

  await postTranscriptToLog(guild, ticket, transcript, summary);
  await dmTranscriptOffer(client, ticket);
  await dmFeedbackPrompt(client, ticket);

  if (channel) {
    const successPayload = {
      components: [new ContainerBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent('<a:checkmark:1482036290022015014> **Ticket closing...**')
      )],
      flags: MessageFlags.IsComponentsV2
    };
    if (statusMessage) {
      await statusMessage.edit(successPayload).catch(() => null);
    } else {
      await channel.send(successPayload).catch(() => null);
    }

    setTimeout(() => {
      channel.delete('Ticket closed').catch(() => null);
    }, CLOSE_DELAY_MS);
  }

  return { ok: true, ticket };
}

async function isBlacklisted(guildId, discordId) {
  const entry = await TicketBlacklist.findOne({ guildId, discordId });
  return !!entry;
}

async function addToBlacklist(guildId, discordId, reason, blacklistedBy) {
  const existing = await TicketBlacklist.findOne({ guildId, discordId });
  if (existing) return { ok: false, error: 'That user is already blacklisted.' };
  await TicketBlacklist.create({ guildId, discordId, reason: reason || null, blacklistedBy });
  return { ok: true };
}

async function removeFromBlacklist(guildId, discordId) {
  const result = await TicketBlacklist.deleteOne({ guildId, discordId });
  if (result.deletedCount === 0) return { ok: false, error: 'That user is not on the blacklist.' };
  return { ok: true };
}

async function listBlacklist(guildId) {
  return TicketBlacklist.find({ guildId }).sort({ blacklistedAt: -1 });
}

async function getTicketForChannel(guildId, channelId) {
  return Ticket.findOne({ guildId, channelId, status: { $in: ['open', 'claimed'] } });
}

async function escalateTicket(guild, ticket, newTypeKey, escalatedBy, reason) {
  const oldType = TICKET_TYPES[ticket.typeKey];
  const newType = TICKET_TYPES[newTypeKey];
  if (!newType) return { ok: false, error: 'Unknown ticket type.' };
  if (newTypeKey === ticket.typeKey) return { ok: false, error: 'This ticket is already that type.' };

  const category = guild.channels.cache.get(newType.categoryId);
  if (!category) return { ok: false, error: 'That target ticket category could not be found - contact an administrator.' };

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) return { ok: false, error: 'Ticket channel not found.' };

  const newOverwrites = await buildBaseOverwrites(guild, newTypeKey, ticket.openerId);

  try {
    await channel.setParent(newType.categoryId, { lockPermissions: false });
    await channel.permissionOverwrites.set(newOverwrites);
    await channel.setName(buildChannelName(newType.namePrefix, ticket.openerUsername, ticket.ticketNumber));
  } catch (err) {
    return { ok: false, error: 'Failed to move the channel.' };
  }

  ticket.typeKey = newTypeKey;
  ticket.status = 'open';
  ticket.claimedBy = null;
  ticket.claimedAt = null;
  ticket.grantedSpeakers = [];
  await ticket.save();

  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `-# <@${ticket.openerId}> <@&${newType.roleId}>\n\n` +
      `### ${newType.emoji} Ticket Escalated\n` +
      `> **From:** ${oldType?.label || ticket.typeKey}\n` +
      `> **To:** ${newType.label}\n` +
      `> **By:** <@${escalatedBy}>` +
      (reason ? `\n> **Reason:** ${reason}` : '')
    ));
  for (const row of buildControlRows(ticket)) {
    container.addActionRowComponents(row);
  }

  const sent = await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { users: [ticket.openerId], roles: [newType.roleId] }
  }).catch(() => null);
  if (sent) {
    ticket.escalatedMessageId = sent.id;
    await ticket.save();
  }

  await logTicketEvent(guild, `escalated from ${oldType?.label || ticket.typeKey} to ${newType.label}`, ticket, { id: escalatedBy });
  return { ok: true, ticket };
}

async function addUserToTicket(guild, ticket, targetUserId, addedBy) {
  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) return { ok: false, error: 'Ticket channel not found.' };

  try {
    await channel.permissionOverwrites.edit(targetUserId, {
      ViewChannel: true, SendMessages: true, ReadMessageHistory: true, AttachFiles: true
    });
  } catch (err) {
    return { ok: false, error: 'Failed to update channel permissions.' };
  }

  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`<a:checkmark:1482036290022015014> <@${targetUserId}> was added to this ticket by <@${addedBy}>.`)
  );
  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { users: [targetUserId] } }).catch(() => null);
  return { ok: true };
}

async function removeUserFromTicket(guild, ticket, targetUserId, removedBy) {
  if (targetUserId === ticket.openerId) {
    return { ok: false, error: 'You can\'t remove the ticket opener - close the ticket instead.' };
  }

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) return { ok: false, error: 'Ticket channel not found.' };

  try {
    await channel.permissionOverwrites.delete(targetUserId);
  } catch (err) {
    return { ok: false, error: 'Failed to update channel permissions.' };
  }

  if (ticket.grantedSpeakers.includes(targetUserId)) {
    ticket.grantedSpeakers = ticket.grantedSpeakers.filter(id => id !== targetUserId);
    await ticket.save();
  }

  const container = new ContainerBuilder().addTextDisplayComponents(
    new TextDisplayBuilder().setContent(`<a:xmark:1482372774684000306> <@${targetUserId}> was removed from this ticket by <@${removedBy}>.`)
  );
  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } }).catch(() => null);
  return { ok: true };
}

async function scheduleCloseRequest(guild, ticket, staffId, reason, delayMinutes) {
  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (!channel) return { ok: false, error: 'Ticket channel not found.' };

  const closeAt = new Date(Date.now() + delayMinutes * 60000);
  ticket.scheduledCloseAt = closeAt;
  ticket.scheduledCloseReason = reason || null;
  ticket.scheduledCloseBy = staffId;
  await ticket.save();

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`ticket_closeapprove_${ticket._id}`).setLabel('Approve & Close Now').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`ticket_closedeny_${ticket._id}`).setLabel('Deny').setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId(`ticket_cancelclose_${ticket._id}`).setLabel('Cancel (Staff)').setStyle(ButtonStyle.Secondary)
  );
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `<@${ticket.openerId}>\n\n` +
      `<:clock_var_2:1515840425628270653> <@${staffId}> has requested this ticket close <t:${Math.floor(closeAt.getTime() / 1000)}:R>.` +
      (reason ? `\n> **Reason:** ${reason}` : '') +
      `\n-# <@${ticket.openerId}>, you can approve this now or deny it below. If you don't respond, it closes automatically at the time above. Staff can also cancel it.`
    ))
    .addActionRowComponents(row);

  await channel.send({
    components: [container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { users: [ticket.openerId] }
  }).catch(() => null);

  return { ok: true, closeAt };
}

async function cancelScheduledClose(ticket, cancelledBy) {
  if (!ticket.scheduledCloseAt) return { ok: false, error: 'This ticket has no scheduled close to cancel.' };
  ticket.scheduledCloseAt = null;
  ticket.scheduledCloseReason = null;
  ticket.scheduledCloseBy = null;
  await ticket.save();
  return { ok: true };
}

async function sweepScheduledCloses(client, guild) {
  const due = await Ticket.find({
    guildId: guild.id,
    status: { $in: ['open', 'claimed'] },
    scheduledCloseAt: { $ne: null, $lte: new Date() }
  });

  for (const ticket of due) {
    await closeTicket(client, guild, ticket._id, ticket.scheduledCloseBy || 'auto', ticket.scheduledCloseReason || 'Scheduled close.')
      .catch(err => console.error(`[Tickets] Scheduled-close fault for ticket #${ticket.ticketNumber}:`, err));
  }
}

async function wipeAllTicketData(guildId) {
  const deleteResult = await Ticket.deleteMany({ guildId });
  await TicketCounter.deleteOne({ guildId });
  activeTicketChannelIds.clear();
  return { deletedTickets: deleteResult.deletedCount };
}

async function sweepInactiveTickets(client, guild) {
  const cutoff = new Date(Date.now() - AUTO_CLOSE_INACTIVITY_MS);
  const stale = await Ticket.find({ guildId: guild.id, status: { $in: ['open', 'claimed'] }, restrictedOpener: { $ne: true }, inactivityOverride: { $ne: true }, lastActivityAt: { $lt: cutoff } });

  for (const ticket of stale) {
    await closeTicket(client, guild, ticket._id, 'auto', `Automatically closed after ${Math.round(AUTO_CLOSE_INACTIVITY_MS / 86400000)} days of inactivity.`)
      .catch(err => console.error(`[Tickets] Auto-close fault for ticket #${ticket.ticketNumber}:`, err));
  }
}

async function setInactivityOverride(guild, ticket, enabled, byUserId) {
  ticket.inactivityOverride = enabled;
  ticket.inactivityOverrideBy = enabled ? byUserId : null;
  ticket.inactivityOverrideAt = enabled ? new Date() : null;
  if (!enabled) ticket.lastActivityAt = new Date();
  await ticket.save();

  const channel = await guild.channels.fetch(ticket.channelId).catch(() => null);
  if (channel) {
    const text = enabled
      ? `### Auto-close disabled\n> <@${byUserId}> turned off the automatic inactivity close for this ticket. It will stay open until staff close it.`
      : `### Auto-close re-enabled\n> <@${byUserId}> turned the automatic inactivity close back on. The ${Math.round(AUTO_CLOSE_INACTIVITY_MS / 86400000)}-day inactivity timer has been restarted.`;
    await channel.send({
      components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text))],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { parse: [] }
    }).catch(() => null);
  }
  return { ok: true, enabled };
}

async function refreshBannerCache() {
  const missing = [
    [PANEL_TOP_BANNER_NAME, PANEL_TOP_BANNER_FILE],
    [PANEL_BOTTOM_BANNER_NAME, PANEL_BOTTOM_BANNER_FILE]
  ].filter(([, file]) => !existsSync(file));

  if (missing.length) {
    return { ok: false, error: `Banner file(s) missing: ${missing.map(([name]) => name).join(', ')} - re-upload the assets/banners/ folder.` };
  }
  return { ok: true, url: `attachment://${PANEL_TOP_BANNER_NAME}` };
}


async function findPanelMessage(channel, marker) {
  // Panels can be buried under 50+ newer messages - page backwards.
  let before = undefined;
  let scanned = 0;
  while (scanned < 500) {
    const msgs = await channel.messages.fetch(before ? { limit: 100, before } : { limit: 100 }).catch(() => null);
    if (!msgs?.size) return null;
    scanned += msgs.size;
    const hit = msgs.find((m) => m.author?.id === channel.client.user.id && JSON.stringify(m.components || []).includes(marker));
    if (hit) return hit;
    before = msgs.last()?.id;
    if (!before) return null;
  }
  return null;
}

async function refreshTicketPanel(guild) {
  try {
    const channel = await guild.channels.fetch(PANEL_CHANNEL_ID).catch(() => null);
    if (!channel?.isTextBased()) return false;
    const panel = await findPanelMessage(channel, 'ticket_panel_select').catch(() => null);
    if (!panel) {
      console.error('[Tickets] panel refresh: panel message not found in channel (scanned up to 500 messages). Post a fresh panel with the ticket panel command.');
      return false;
    }
    const { container, files } = await buildPanelContainer(guild);
    await panel.edit({ components: [container], files: files?.length ? files : undefined, flags: MessageFlags.IsComponentsV2 })
      .catch(err => console.error('[Tickets] panel edit failed:', err.message));
    return true;
  } catch (err) {
    console.error('[Tickets] panel refresh failed:', err.message);
    return false;
  }
}

module.exports = {
  TICKET_TYPES,
  PANEL_CHANNEL_ID,
  TICKET_LOG_CHANNEL_ID,
  MAX_OPEN_TICKETS_PER_USER,
  AUTO_CLOSE_INACTIVITY_MS,
  hasTicketAccess,
  getEligibleRoleIds,
  buildTicketSelectMenu,
  buildPanelContainer,
  refreshTicketPanel,
  PANEL_TOP_BANNER_URL,
  PANEL_BOTTOM_BANNER_URL,
  buildPanelBannerFiles,
  buildOpenModal,
  openTicket,
  claimTicket,
  unclaimTicket,
  requestToSpeak,
  resolveSpeakRequest,
  closeTicket,
  getTicketForChannel,
  escalateTicket,
  isBlacklisted,
  addToBlacklist,
  removeFromBlacklist,
  listBlacklist,
  scheduleCloseRequest,
  cancelScheduledClose,
  sweepScheduledCloses,
  wipeAllTicketData,
  addUserToTicket,
  removeUserFromTicket,
  sendTranscriptFile,
  rateTicket,
  sweepInactiveTickets,
  setInactivityOverride,
  refreshBannerCache,
  isTicketChannel,
  loadActiveTicketChannels,
  bumpActivity
};