const { 
  SlashCommandBuilder, 
  ModalBuilder, 
  TextInputBuilder, 
  TextInputStyle, 
  ActionRowBuilder, 
  ButtonBuilder, 
  ButtonStyle,
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder
} = require('discord.js');
const mongoose = require('mongoose');
const { denyMissingRole } = require('../utils/permissions');
const Partnership = require('../models/Partnership');

// Just drop banner image URLs in here — leave either one as an empty string
// to skip that banner entirely.
const UPPER_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576574949106258130/Arkansas-pship.png?ex=6b0d6b57&is=6b0c19d7&hm=54264318de3f89f264bce082a29be9d953fa209e2f49ece712721e51fb2edae3&';
const LOWER_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';

const settings = {
  ownerId: '1173697225914859642',
  allowedRoleId: '1482026339790754085',
  repRoleId: '1509268564870168687'
};
const PARTNERSHIP_CHANNEL_ID = '1482025131894112266';
const PARTNERSHIP_LOG_CHANNEL_ID = '1573459585212096625';
const TERMINATE_BUTTON_PREFIX = 'partnership_terminate_';

// Shared builder so the modal-submit handler (below) and index.js's own
// 'pm_' handling both produce an identical Components V2 layout. Two
// MediaGallery blocks — one before the text, one after — give an upper
// and lower banner around the partnership details, since a Container has
// no single "image" field the way an Embed does.
function buildPartnershipContainer({ partnershipId, managerMention, repId, serverName, adText, repRoleId, inviteLink }) {
  const container = new ContainerBuilder();

  if (UPPER_BANNER_URL) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(UPPER_BANNER_URL)
      )
    );
  }

  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `# <:partnerships:1516048354449031281> Server Partnership\n` +
      `-# Official community partnership listing`
    )
  );

  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### <:wave1:1515840445530374196> ${serverName}\n` +
      `<:members:1509563971190001764> **Representative:** <@${repId}>\n` +
      `<:developerr:1516086278142300210> **Partnership manager:** ${managerMention}`
    )
  );
  container.addSeparatorComponents(
    new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
  );
  container.addTextDisplayComponents(
    new TextDisplayBuilder().setContent(
      `### <:cheers:1515840421727834214> About this partnership\n` +
      `**Partnership ID:** \`${partnershipId}\`\n\n` +
      `**Community advertisement**\n${adText}`
    )
  );

  if (LOWER_BANNER_URL) {
    container.addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(
        new MediaGalleryItemBuilder().setURL(LOWER_BANNER_URL)
      )
    );
  }

  const actionRow = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel('Visit Partner Server')
      .setURL(inviteLink)
  );
  container.addActionRowComponents(actionRow);

  return container;
}

function partnershipMessageUrl(guildId, channelId, messageId) {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}

function buildPartnershipLogContainer({ record, status = 'active', publicMessageUrl = null, closedBy = null, reason = null }) {
  const isActive = status === 'active';
  const statusLabel = isActive ? 'Active partnership' : status === 'representative_left' ? 'Closed · Representative left' : 'Terminated';
  const container = new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `### <:partnerships:1516048354449031281> Partnership Log\n-# ${statusLabel}`
    ))
    .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(
      `**Partner server**\n${record.serverName}\n\n` +
      `**Representative**\n<@${record.representativeId}>\n\n` +
      `**Created by**\n${record.managerId ? `<@${record.managerId}>` : 'Previously recorded'}\n\n` +
      `**Partnership ID**\n\`${record.partnershipId}\`` +
      (isActive && publicMessageUrl ? `\n\n**Public listing**\n[Open partnership message](${publicMessageUrl})` : '') +
      (!isActive ? `\n\n**Closed by**\n${closedBy ? `<@${closedBy}>` : 'System'}\n\n**Reason**\n> ${reason || (status === 'representative_left' ? 'The representative left the server.' : 'No reason provided.')}` : '')
    ));

  if (isActive) {
    const row = new ActionRowBuilder().addComponents(
      ...(publicMessageUrl ? [new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View Partnership').setURL(publicMessageUrl)] : []),
      new ButtonBuilder()
        .setCustomId(`${TERMINATE_BUTTON_PREFIX}${record.partnershipId}`)
        .setLabel('Terminate Partnership')
        .setStyle(ButtonStyle.Danger)
    );
    container.addActionRowComponents(row);
  }
  return container;
}

async function postPartnershipLog(guild, record) {
  const channel = await guild.channels.fetch(PARTNERSHIP_LOG_CHANNEL_ID).catch(() => null);
  if (!channel?.isTextBased()) throw new Error(`Partnership logs channel ${PARTNERSHIP_LOG_CHANNEL_ID} is unavailable.`);
  const url = partnershipMessageUrl(guild.id, record.channelId, record.messageId);
  return channel.send({
    components: [buildPartnershipLogContainer({ record, publicMessageUrl: url })],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
  });
}

function stripTerminateButtons(components = []) {
  const result = [];
  for (const component of components) {
    const json = component?.toJSON ? component.toJSON() : JSON.parse(JSON.stringify(component));
    const customId = json.custom_id || json.customId;
    if (customId?.startsWith(TERMINATE_BUTTON_PREFIX)) continue;
    if (Array.isArray(json.components)) {
      json.components = stripTerminateButtons(json.components);
      if (json.type === 1 && json.components.length === 0) continue;
    }
    result.push(json);
  }
  return result;
}

async function addTerminationButtonsToExistingListings(guild) {
  const scope = {
    $or: [
      { guildId: guild.id },
      ...(process.env.GUILD_ID === guild.id ? [{ guildId: { $exists: false } }] : [])
    ]
  };
  const records = await Partnership.find(scope);
  let updated = 0;

  for (const record of records) {
    const channel = await guild.channels.fetch(record.channelId).catch(() => null);
    const message = channel ? await channel.messages.fetch(record.messageId).catch(() => null) : null;
    if (message) {
      const existing = message.components.map(component => component.toJSON());
      const cleaned = stripTerminateButtons(message.components);
      if (JSON.stringify(existing) !== JSON.stringify(cleaned)) {
        await message.edit({ components: cleaned, flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } })
          .catch(error => console.error(`[Partnership] Could not remove the public termination button from ${record.partnershipId}:`, error.message));
      }
    }

    if (record.logMessageId && record.logChannelId) continue;
    if (!message) continue;
    try {
      const logMessage = await postPartnershipLog(guild, record);
      record.logMessageId = logMessage.id;
      record.logChannelId = logMessage.channelId;
      await record.save();
      updated++;
    } catch (error) {
      console.error(`[Partnership] Could not create a management log for ${record.partnershipId}:`, error.message);
    }
  }

  console.log(`[Partnership] Migrated ${updated} active listing(s) to separate management logs.`);
  return updated;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('partner')
    .setDescription('Create and manage community partnerships.')
    .setDMPermission(false)
    .addSubcommand(subcommand =>
      subcommand.setName('create')
        .setDescription('Create a public partnership listing for another community.')
        .addStringOption(option =>
          option.setName('server-name')
            .setDescription('The name of the partner community.')
            .setRequired(true))
        .addUserOption(option =>
          option.setName('representative')
            .setDescription('The current server member representing the partner community.')
            .setRequired(true))),

  async execute(interaction) {
    const OWNER_ID = settings.ownerId;
    const ALLOWED_ROLE_ID = settings.allowedRoleId;
    const isOwner = interaction.user.id === OWNER_ID;

    if (!interaction.member.roles.cache.has(ALLOWED_ROLE_ID) && !isOwner && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, ALLOWED_ROLE_ID, 'or being the designated bot owner');
    }

    return handleCreate(interaction);
  },

  buildPartnershipContainer,
  buildPartnershipLogContainer,
  postPartnershipLog,
  partnershipMessageUrl,
  addTerminationButtonsToExistingListings,

  async handleModal(interaction) {
    if (!interaction.isModalSubmit() || !interaction.customId.startsWith('pm_')) return;

    try {
      if (mongoose.connection.readyState !== 1) {
        return interaction.reply({ content: 'Database processing clusters are offline.', ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true }).catch(console.error);

      const TARGET_PUBLIC_CHANNEL_ID = PARTNERSHIP_CHANNEL_ID;
      const REP_ROLE_ID = settings.repRoleId;
      
      const parts = interaction.customId.split('_');
      const repId = parts[1];
      const stageToken = parts[2];

      const stagingData = await mongoose.connection.db.collection('partner_staging').findOne({ stageToken: stageToken });
      
      if (!stagingData) {
        return interaction.editReply({ content: 'Partnership session data timed out or missing. Please try again.' });
      }

      const serverName = stagingData.name;
      const serverAdText = interaction.fields.getTextInputValue('server_ad_text');
      let inviteLink = interaction.fields.getTextInputValue('server_invite_link').trim();
      
      if (!inviteLink.startsWith('http://') && !inviteLink.startsWith('https://')) {
        inviteLink = `https://${inviteLink}`;
      }

      const partnershipId = `PRTN-${Date.now().toString(36).toUpperCase()}`;

      const member = await interaction.guild.members.fetch(repId).catch(() => null);
      if (!member) return interaction.editReply({ content: 'The selected representative must still be a member of this server. Please start a new partnership form.' });

      const publicChannel = await interaction.guild.channels.fetch(TARGET_PUBLIC_CHANNEL_ID).catch(() => null);
      if (!publicChannel) {
        return interaction.editReply({ content: 'Outbound public layout channel unreachable.' });
      }
      const addedRepresentativeRole = !member.roles.cache.has(REP_ROLE_ID);
      if (addedRepresentativeRole) await member.roles.add(REP_ROLE_ID, 'Assigned as a partnership representative');

      const container = buildPartnershipContainer({
        partnershipId,
        managerMention: interaction.user.toString(),
        repId,
        serverName,
        adText: serverAdText,
        repRoleId: REP_ROLE_ID,
        inviteLink
      });

      const msg = await publicChannel.send({
        components: [container.toJSON()],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: { parse: [] }
      }).catch(() => null);

      if (!msg) {
        if (addedRepresentativeRole) await member.roles.remove(REP_ROLE_ID, 'Partnership listing could not be created').catch(() => null);
        return interaction.editReply({ content: 'Failed to post the layout. Ensure I have "View Channel" and "Send Messages" permissions in the target channel.' });
      }

      let partnershipLogMessage = null;
      let partnershipRecord = null;
      try {
        partnershipRecord = await Partnership.create({
          guildId: interaction.guild.id,
          partnershipId,
          messageId: msg.id,
          channelId: publicChannel.id,
          representativeId: repId,
          managerId: interaction.user.id,
          serverName,
          advertisementText: serverAdText
        });
        partnershipLogMessage = await postPartnershipLog(interaction.guild, partnershipRecord);
        partnershipRecord.logMessageId = partnershipLogMessage.id;
        partnershipRecord.logChannelId = partnershipLogMessage.channelId;
        await partnershipRecord.save();
      } catch (dbErr) {
        await partnershipLogMessage?.delete().catch(() => null);
        await Partnership.deleteOne({ partnershipId }).catch(() => null);
        await msg.delete().catch(() => null);
        if (addedRepresentativeRole) await member.roles.remove(REP_ROLE_ID, 'Partnership record could not be saved').catch(() => null);
        return interaction.editReply({ content: `Database Error: ${dbErr.message}` });
      }

      await mongoose.connection.db.collection('partner_staging').deleteOne({ stageToken: stageToken });

      return interaction.editReply({ content: `<:check_mark:1515840419848786012> Successfully saved alliance log entry under key: \`${partnershipId}\`` });

    } catch (err) {
      try {
        const respond = (interaction.deferred || interaction.replied)
          ? interaction.editReply.bind(interaction)
          : interaction.reply.bind(interaction);
        await respond({ content: `Error: ${err.message}`, ephemeral: true });
      } catch {}
    }
  }
};

async function handleCreate(interaction) {
  if (mongoose.connection.readyState !== 1) {
    return interaction.reply({ 
      content: 'Database processing clusters are offline.', 
      ephemeral: true 
    });
  }

  const serverName = interaction.options.getString('server-name');
  const targetRep = interaction.options.getUser('representative');
  const stageToken = Math.random().toString(36).substring(2, 10).toUpperCase();

  const modal = new ModalBuilder()
    .setCustomId(`pm_${targetRep.id}_${stageToken}`)
    .setTitle('Partnership Configuration Form');

  const adInput = new TextInputBuilder()
    .setCustomId('server_ad_text')
    .setLabel('Paste the server advertisement text below:')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setPlaceholder('Paste advertisement copy layout details here...');

  const linkInput = new TextInputBuilder()
    .setCustomId('server_invite_link')
    .setLabel('Provide their direct invite link:')
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setPlaceholder('https://discord.gg/...');

  modal.addComponents(
    new ActionRowBuilder().addComponents(adInput),
    new ActionRowBuilder().addComponents(linkInput)
  );

  await interaction.showModal(modal);

  await mongoose.connection.db.collection('partner_staging').insertOne({
    stageToken,
    repId: targetRep.id,
    guildId: interaction.guild.id,
    name: serverName,
    createdAt: new Date()
  });
}

