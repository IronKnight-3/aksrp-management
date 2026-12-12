const {
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags
} = require('discord.js');
const Promotion = require('../models/Promotion');
const { getMemberRank, getRank, computeFinalRoleIds, computeRevertedRoleIds } = require('./ranks');

const PROMOTION_CHANNEL_ID = '1459609024805732368';

const DOT = '<:dot_Blue:1516055559219187732>';
const CHECK = '<a:checkmark:1482036290022015014>';
const XMARK = '<a:xmark:1482372774684000306>';

function rankMention(rank) {
  return rank ? `<@&${rank.id}>` : 'None';
}

let PROMO_TOP_BANNER_URL = process.env.PROMOTION_BANNER_URL || 'https://i.ibb.co/4RJdhXhj/Arkansas-promotions.png';
let PROMO_BOTTOM_BANNER_URL = process.env.INFRACTION_BANNER_BOTTOM_URL || 'https://i.ibb.co/m5zMgn6K/Arkansas-footer.png';
let _promoBannerCheckedAt = 0;
async function _promoBannerUsable(url) {
  if (!url) return false;
  try { const r = await fetch(url, { headers: { Range: 'bytes=0-0' } }); return r.ok; } catch { return false; }
}
async function _findPromoBanner(guild, filename) {
  try {
    const chId = process.env.DISCORD_BANNER_CHANNEL_ID || '1459609025254527205';
    const channel = await guild.channels.fetch(chId).catch(() => null);
    if (!channel?.isTextBased()) return null;
    const msgs = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    if (!msgs) return null;
    for (const m of msgs.values()) {
      const att = m.attachments?.find(x => x.name === filename);
      if (att) return att.url;
    }
  } catch {}
  return null;
}
async function refreshPromotionBanners(guild) {
  if (_promoBannerCheckedAt && Date.now() - _promoBannerCheckedAt < 3600e3) return;
  _promoBannerCheckedAt = Date.now();
  if (!(await _promoBannerUsable(PROMO_TOP_BANNER_URL)) && guild) PROMO_TOP_BANNER_URL = await _findPromoBanner(guild, 'Arkansas-promotions.png').catch(() => null);
  if (!(await _promoBannerUsable(PROMO_BOTTOM_BANNER_URL)) && guild) PROMO_BOTTOM_BANNER_URL = await _findPromoBanner(guild, 'Arkansas-footer.png').catch(() => null);
  if (!(await _promoBannerUsable(PROMO_TOP_BANNER_URL))) PROMO_TOP_BANNER_URL = null;
  if (!(await _promoBannerUsable(PROMO_BOTTOM_BANNER_URL))) PROMO_BOTTOM_BANNER_URL = null;
}

function buildPromotionAnnouncement({ promoterId, targetId, oldRank, newRank, reason, notes }) {
  const timestampUnix = Math.floor(Date.now() / 1000);
  const text =
    `## <:cheers:1515840421727834214>  Staff Promotion\n` +
    `-# CC: <@${promoterId}> | <@${targetId}>\n` +
    `-# <t:${timestampUnix}:F>\n` +
    `> We\u00b4d like to congratulate <@${targetId}> on being promoted to <@&${newRank.id}> \n` +
    `### Promotion Information:\n` +
    `${DOT} **Promoted:** <@${targetId}>\n` +
    `${DOT} **Promoted by:** <@${promoterId}>\n\n` +
    `> ${DOT} **Old Rank:** ${rankMention(oldRank)}\n` +
    `> ${DOT} **New Rank:** <@&${newRank.id}>\n\n` +
    `- **Reason:** \`${reason}\`\n` +
    `-# Notes: ${notes || 'None provided'}`;

  const container = new ContainerBuilder();
  if (PROMO_TOP_BANNER_URL) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(PROMO_TOP_BANNER_URL))).addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  container    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
  if (PROMO_BOTTOM_BANNER_URL) container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)).addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(PROMO_BOTTOM_BANNER_URL)));
  return container
}

async function assertRoleHierarchy(guild, roleIds) {
  const botMember = await guild.members.fetch(guild.client.user.id);
  for (const id of roleIds) {
    const role = guild.roles.cache.get(id);
    if (!role) return `A required role (\`${id}\`) no longer exists in this server.`;
    if (role.position >= botMember.roles.highest.position) {
      return `I can't manage ${role} — it sits higher than my own highest role.`;
    }
  }
  return null;
}

async function applyPromotion(guild, targetMember, newRank, opts) {
  await refreshPromotionBanners(guild).catch(() => {});
  const { promotedById, reason, notes = null, cooldownOverridden = false } = opts;
  const currentRank = getMemberRank(targetMember);
  const { finalRoleIds, idsToAdd } = computeFinalRoleIds(targetMember, newRank);

  const hierarchyError = await assertRoleHierarchy(guild, idsToAdd);
  if (hierarchyError) return { ok: false, error: hierarchyError };

  try {
    await targetMember.roles.set([...finalRoleIds], reason ? reason.slice(0, 512) : `Promoted to ${newRank.name}`);
  } catch (err) {
    return { ok: false, error: `Discord rejected the role update: ${err.message}` };
  }

  const announcement = buildPromotionAnnouncement({
    promoterId: promotedById,
    targetId: targetMember.id,
    oldRank: currentRank,
    newRank,
    reason,
    notes
  });

  let announced = false;
  let announcementMessageId = null;
  const channel = await guild.channels.fetch(PROMOTION_CHANNEL_ID).catch(() => null);
  if (channel) {
    // FIXED: Added allowedMentions so roles don't ping, but users do.
    await channel.send({ 
      components: [announcement], 
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [promotedById, targetMember.id], roles: [] }
    })
      .then(msg => { announced = true; announcementMessageId = msg.id; })
      .catch(err => console.error('Failed to send promotion announcement:', err));
  }

  let dmSent = false;
  await targetMember.send({ components: [announcement], flags: MessageFlags.IsComponentsV2 })
    .then(() => { dmSent = true; })
    .catch(() => {}); 

  await Promotion.create({
    guildId: guild.id,
    discordId: targetMember.id,
    oldRankId: currentRank?.id || null,
    oldRankName: currentRank?.name || null,
    newRankId: newRank.id,
    newRankName: newRank.name,
    promotedById,
    reason,
    notes,
    cooldownOverridden,
    announcementMessageId
  });

  return { ok: true, oldRank: currentRank, announced, dmSent };
}

async function voidPromotion(guild, promotionDoc, opts) {
  const { voidedById, reason = null } = opts;
  const oldRank = promotionDoc.oldRankId ? getRank(promotionDoc.oldRankId) : null;

  const targetMember = await guild.members.fetch(promotionDoc.discordId).catch(() => null);
  let dmSent = false;

  if (targetMember) {
    const revertedRoleIds = computeRevertedRoleIds(targetMember, oldRank);
    const currentIds = new Set(targetMember.roles.cache.keys());
    const touchedIds = new Set([...currentIds].filter(id => !revertedRoleIds.has(id))
      .concat([...revertedRoleIds].filter(id => !currentIds.has(id))));

    const hierarchyError = await assertRoleHierarchy(guild, touchedIds);
    if (hierarchyError) return { ok: false, error: hierarchyError };

    try {
      await targetMember.roles.set([...revertedRoleIds], `Promotion to ${promotionDoc.newRankName} voided by ${voidedById}${reason ? `: ${reason}` : ''}`);
    } catch (err) {
      return { ok: false, error: `Discord rejected the role update: ${err.message}` };
    }

    await targetMember.send({
      components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### ${XMARK} Promotion Voided\n` +
        `Your promotion to **${promotionDoc.newRankName}** has been voided.\n` +
        `${DOT} **Reverted to:** ${rankMention(oldRank)}\n` +
        `${DOT} **Reason:** ${reason || 'No reason provided'}`
      ))],
      flags: MessageFlags.IsComponentsV2
    }).then(() => { dmSent = true; }).catch(() => {});
  }

  const channel = await guild.channels.fetch(PROMOTION_CHANNEL_ID).catch(() => null);
  if (channel) {
    if (promotionDoc.announcementMessageId) {
      await channel.messages.delete(promotionDoc.announcementMessageId).catch(() => {}); 
    }
    await channel.send({
      components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
        `### ${CHECK} Promotion Voided\n` +
        `<@${voidedById}> voided <@${promotionDoc.discordId}>'s promotion to **${promotionDoc.newRankName}**` +
        `${oldRank ? ` — reverted to ${rankMention(oldRank)}` : ' — reverted to no rank'}.\n` +
        `-# Reason: ${reason || 'No reason provided'}`
      ))],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { users: [voidedById, promotionDoc.discordId], roles: [] } // Also fixed this one to ping users, not roles
    }).catch(err => console.error('Failed to post promotion-voided notice:', err));
  }

  await Promotion.deleteOne({ _id: promotionDoc._id });

  return { ok: true, memberLeft: !targetMember, dmSent };
}

module.exports = { PROMOTION_CHANNEL_ID, buildPromotionAnnouncement, applyPromotion, voidPromotion };