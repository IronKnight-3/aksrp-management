const {
  ContainerBuilder, TextDisplayBuilder, SectionBuilder, SeparatorBuilder,
  SeparatorSpacingSize, MediaGalleryBuilder, MediaGalleryItemBuilder,
  ButtonBuilder, ButtonStyle
} = require('discord.js');
const { HIGH_RANK_ROLE_ID } = require('./ranks');
const { resolveBannerUrl } = require('./bannerUrls');

const REVIEW_ROLE_ID = HIGH_RANK_ROLE_ID;
const RESULT_CHANNEL_ID = '1482131323895288071';
const APPLICATION_TYPES = {
  discord_staff: { label: 'Discord Staff Application', emoji: '<:staff:1535976101682090005>', roleIds: ['1459609014865236030', '1482017095117176873'] },
  erlc_staff: { label: 'ER:LC Staff', emoji: '<:id_card:1515840433547116685>', roleIds: ['1459609014852784441'] },
  partnership_manager: { label: 'Partnership Manager', emoji: '<:partnerships:1516048354449031281>', roleIds: ['1482026339790754085'] }
};

function hasRoleOrHigher(member, roleId) {
  if (member.id === member.guild.ownerId) return true;
  const role = member.guild.roles.cache.get(roleId);
  return !!role && member.roles.highest.position >= role.position;
}

const TOP_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576574951362920591/Arkansas-results.png?ex=6b0d6b57&is=6b0c19d7&hm=03d3100aea6b9b1e7d4a38b6badb2423306d5af9e4e4ef9ec2bf9695ded52c52&';
const BOTTOM_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';

async function buildApplicationResultContainer({ approved, applicantId, reviewerId, typeLabel, guild }) {
  const body = approved
    ? `# Application Results\n \nHello <@${applicantId}>, we would like to announce that you have **passed** your application for ${typeLabel}, you can see information below!\n\n> ### Information:\n- Applicant: <@${applicantId}>\n- Reviewed by: <@${reviewerId}>\n- Application type: ${typeLabel}\n\n-# Information: If you did not recieve your roles within **24 hours** open a Directive ticket in  <#1459609015809085492>.\n \n`
    : `# Application Results\n \nHello <@${applicantId}>, we regret to announce that you have **failed** your application for ${typeLabel}, you can see information below!\n\n> ### Information:\n- Applicant: <@${applicantId}>\n- Reviewed by: <@${reviewerId}>\n- Application type: ${typeLabel}\n\n-# Information: If you think that this choice was false or a mistake was made please open a ticket in  <#1459609015809085492>.\n \n`;
  const statusButton = new ButtonBuilder().setCustomId('p_344170687637753858')
    .setLabel(approved ? 'Status: Passed' : 'Status: Failed')
    .setStyle(approved ? ButtonStyle.Success : ButtonStyle.Danger).setDisabled(true);
  const container = new ContainerBuilder().setAccentColor(approved ? 1306958 : 15799063);
  const topBanner = await resolveBannerUrl(TOP_BANNER_URL, guild).catch(() => null);
  if (topBanner) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(topBanner)));
  container
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addSectionComponents(new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(body)).setButtonAccessory(statusButton))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
  const bottomBanner = await resolveBannerUrl(BOTTOM_BANNER_URL, guild).catch(() => null);
  if (bottomBanner) container.addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(bottomBanner)));
  return container;
}

module.exports = { APPLICATION_TYPES, RESULT_CHANNEL_ID, REVIEW_ROLE_ID, hasRoleOrHigher, buildApplicationResultContainer };
