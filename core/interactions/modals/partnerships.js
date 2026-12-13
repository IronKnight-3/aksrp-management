// Modal handlers: partnerships.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { MessageFlags, Partnership, mongoose } = require('../../shared');
const { ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const { TEAM_TAGS, hasPromoteAccess } = require('../../../utils/ranks');
const REPRESENTATIVE_ROLE_ID = '1509268564870168687';

function partnershipGuildScope(guildId) {
  return {
    $or: [
      { guildId },
      ...(process.env.GUILD_ID === guildId ? [{ guildId: { $exists: false } }] : [])
    ]
  };
}


module.exports = [
  {
    match: interaction => interaction.customId?.startsWith('partnership_terminate_reason_'),
    async handle(interaction) {
      try {
      const match = interaction.customId.match(/^partnership_terminate_reason_(PRTN-[A-Z0-9]+)_(\d{17,20})_(\d{17,20})$/);
      if (!match) return interaction.reply({ content: 'This termination form is invalid.', flags: [MessageFlags.Ephemeral] });

      const [, partnershipId, actorId, logMessageId] = match;
      if (actorId !== interaction.user.id) {
        return interaction.reply({ content: 'This form belongs to another management member.', flags: [MessageFlags.Ephemeral] });
      }

      const isOwner = interaction.user.id === interaction.guild.ownerId;
      if (!hasPromoteAccess(interaction.member, isOwner)) {
        return interaction.reply({ content: `Only ${TEAM_TAGS.management} or higher may terminate partnerships.`, flags: [MessageFlags.Ephemeral], allowedMentions: { parse: [] } });
      }

      if (mongoose.connection.readyState !== 1) {
        return interaction.reply({ content: 'Database processing clusters are offline.', flags: [MessageFlags.Ephemeral] });
      }
      await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

      const record = await Partnership.findOne({
        partnershipId,
        ...partnershipGuildScope(interaction.guild.id)
      });
      if (!record) return interaction.editReply({ content: 'This partnership is no longer active.' });
      if (record.logMessageId !== logMessageId || record.logChannelId !== interaction.channelId) {
        return interaction.editReply({ content: 'This termination form does not match the partnership log entry.' });
      }

      const reason = interaction.fields.getTextInputValue('termination_reason').trim();
      if (reason.length < 3) return interaction.editReply({ content: 'Please enter a reason with at least 3 characters.' });

      const removed = await Partnership.findOneAndDelete({ _id: record._id });
      if (!removed) return interaction.editReply({ content: 'This partnership was already terminated.' });

      let listingRemoved = true;
      const publicChannel = await interaction.guild.channels.fetch(removed.channelId).catch(() => null);
      const publicMessage = publicChannel ? await publicChannel.messages.fetch(removed.messageId).catch(() => null) : null;
      if (publicMessage) {
        await publicMessage.delete().catch(error => {
          listingRemoved = false;
          console.error(`[Partnership] Could not remove public listing ${partnershipId}:`, error.message);
        });
      }

      const { buildPartnershipLogContainer } = require('../../../commands/partner');
      const logChannel = await interaction.guild.channels.fetch(removed.logChannelId || interaction.channelId).catch(() => null);
      const logMessage = logChannel ? await logChannel.messages.fetch(removed.logMessageId || logMessageId).catch(() => null) : null;
      if (logMessage) {
        await logMessage.edit({
          components: [buildPartnershipLogContainer({ record: removed, status: 'terminated', closedBy: interaction.user.id, reason })],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] }
        }).catch(error => console.error(`[Partnership] Could not finalize log ${partnershipId}:`, error.message));
      }

      if (removed.representativeId) {
        const remaining = await Partnership.countDocuments({
          representativeId: removed.representativeId,
          ...partnershipGuildScope(interaction.guild.id)
        });
        if (remaining === 0) {
          const representative = await interaction.guild.members.fetch(removed.representativeId).catch(() => null);
          if (representative?.roles.cache.has(REPRESENTATIVE_ROLE_ID)) {
            await representative.roles.remove(REPRESENTATIVE_ROLE_ID, `Partnership ${partnershipId} terminated`).catch(error => {
              console.error(`[Partnership] Could not remove representative role from ${removed.representativeId}:`, error.message);
            });
          }
        }
      }

      const representative = await interaction.guild.members.fetch(removed.representativeId).catch(() => null);
      let representativeNotified = false;
      if (representative) {
        const notice = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `### <:partnerships:1516048354449031281> Partnership Terminated\n` +
          `Your partnership listing for **${removed.serverName}** has been terminated by <@${interaction.user.id}>.\n\n` +
          `**Reason**\n> ${reason}\n\n` +
          `**Partnership ID**\n\`${removed.partnershipId}\``
        ));
        representativeNotified = await representative.send({
          components: [notice],
          flags: MessageFlags.IsComponentsV2,
          allowedMentions: { parse: [] }
        }).then(() => true).catch(error => {
          console.error(`[Partnership] Could not notify representative ${removed.representativeId}:`, error.message);
          return false;
        });
      }

      const summary = representativeNotified
        ? `The termination reason was sent to <@${removed.representativeId}>.`
        : 'The partnership was terminated, but I could not send a DM to the representative.';
      return interaction.editReply({
        content: `${listingRemoved ? 'Partnership terminated and the public listing was removed.' : 'Partnership terminated, but the public listing could not be removed.'} ${summary}`,
        allowedMentions: { parse: [] }
      });
      } catch (error) {
        console.error('[Partnership] Termination modal failed:', error);
        const respond = (interaction.deferred || interaction.replied)
          ? interaction.editReply.bind(interaction)
          : interaction.reply.bind(interaction);
        return respond({ content: `Partnership termination failed: ${error.message}`, flags: [MessageFlags.Ephemeral] }).catch(() => null);
      }
    }
  },

  // Partnership modal submission
  {
    match: (interaction) => interaction.customId.startsWith('pm_'),
    async handle(interaction) {
      try {
        if (mongoose.connection.readyState !== 1) {
          return interaction.reply({ content: 'Database processing clusters are offline.', flags: [MessageFlags.Ephemeral] });
        }
        await interaction.deferReply({ flags: [MessageFlags.Ephemeral] });

        const TARGET_PUBLIC_CHANNEL_ID = '1482025131894112266';
        const REP_ROLE_ID = '1509268564870168687';
        const parts      = interaction.customId.split('_');
        const repId      = parts[1];
        const stageToken = parts[2];

        const stagingData = await mongoose.connection.db.collection('partner_staging').findOne({ stageToken });
        if (!stagingData) {
          return interaction.editReply({ content: 'Partnership session data timed out or missing. Please try again.' });
        }
        if (stagingData.guildId && stagingData.guildId !== interaction.guild.id) {
          return interaction.editReply({ content: 'This form was started in a different server. Please start a new partnership form here.' });
        }

        const serverName   = stagingData.name;
        const serverAdText = interaction.fields.getTextInputValue('server_ad_text');
        let inviteLink     = interaction.fields.getTextInputValue('server_invite_link').trim();
        if (!inviteLink.startsWith('http://') && !inviteLink.startsWith('https://')) {
          inviteLink = `https://${inviteLink}`;
        }

        const partnershipId = `PRTN-${Date.now().toString(36).toUpperCase()}`;
        const member = await interaction.guild.members.fetch(repId).catch(() => null);
        if (!member) return interaction.editReply({ content: 'The selected representative must still be a member of this server. Please start a new partnership form.' });

        const publicChannel = await interaction.guild.channels.fetch(TARGET_PUBLIC_CHANNEL_ID).catch(() => null);
        if (!publicChannel) return interaction.editReply({ content: 'Outbound public layout channel unreachable.' });

        const addedRepresentativeRole = !member.roles.cache.has(REP_ROLE_ID);
        if (addedRepresentativeRole) await member.roles.add(REP_ROLE_ID, 'Assigned as a partnership representative');

        const { buildPartnershipContainer } = require('../../../commands/partner');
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
          flags: [MessageFlags.IsComponentsV2],
          allowedMentions: { parse: [] }
        }).catch(() => null);
        if (!msg) {
          if (addedRepresentativeRole) await member.roles.remove(REP_ROLE_ID, 'Partnership listing could not be created').catch(() => null);
          return interaction.editReply({ content: 'Failed to post the listing. Check the bot’s permissions in the target channel.' });
        }

        let partnershipRecord;
        try {
          partnershipRecord = await Partnership.create({
            guildId:          interaction.guild.id,
            partnershipId,
            messageId:        msg.id,
            channelId:        publicChannel.id,
            representativeId: repId,
            managerId:        interaction.user.id,
            serverName,
            advertisementText: serverAdText
          });
        } catch (dbErr) {
          await msg.delete().catch(() => null);
          if (addedRepresentativeRole) await member.roles.remove(REP_ROLE_ID, 'Partnership record could not be saved').catch(() => null);
          return interaction.editReply({ content: 'Failed to save the partnership record. The listing and newly assigned representative role were rolled back.' });
        }

        let partnershipLogMessage = null;
        try {
          const { postPartnershipLog } = require('../../../commands/partner');
          partnershipLogMessage = await postPartnershipLog(interaction.guild, partnershipRecord);
          partnershipRecord.logMessageId = partnershipLogMessage.id;
          partnershipRecord.logChannelId = partnershipLogMessage.channelId;
          await partnershipRecord.save();
        } catch (logErr) {
          await partnershipLogMessage?.delete().catch(() => null);
          await Partnership.deleteOne({ _id: partnershipRecord._id }).catch(() => null);
          await msg.delete().catch(() => null);
          if (addedRepresentativeRole) await member.roles.remove(REP_ROLE_ID, 'Partnership log could not be created').catch(() => null);
          return interaction.editReply({ content: `Could not create the partnership management log: ${logErr.message}. The public listing and newly assigned representative role were rolled back.` });
        }

        await mongoose.connection.db.collection('partner_staging').deleteOne({ stageToken });
        return interaction.editReply({ content: `Successfully saved alliance log entry under key: \`${partnershipId}\`` });

      } catch (err) {
        try {
          const respond = (interaction.deferred || interaction.replied)
            ? interaction.editReply.bind(interaction)
            : interaction.reply.bind(interaction);
          await respond({ content: `Process failed. Error: \`${err.message}\``, flags: [MessageFlags.Ephemeral] });
        } catch {}
      }
      return CONTINUE;
    }
  },
];
