// Modal handlers: staff infractions (/infract form + the Void button's reason form).
const { MessageFlags } = require('discord.js');
const infractions = require('../../../utils/infractions');
const { submitTerminationRequest } = require('../../../utils/infractionApprovals');
const { getRank, isTeamTag, getMemberRank } = require('../../../utils/ranks');
const { syncRank } = require('../../../utils/robloxGroup'); // <-- ADDED

const OK = '<a:checkmark:1482036290022015014>';
const NO = '<a:xmark:1482372774684000306>';

const finish = (interaction, text) => interaction.editReply({
  components: [infractions.simpleContainer(infractions.clip(text, 3900))],
  flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] }
});

module.exports = [
  {
    match: (interaction) => interaction.customId.startsWith('infraction_modal_'),
    async handle(interaction) {
      const parts = interaction.customId.split('_');
      const key = parts.pop();
      const type = parts.slice(2).join('_');
      
      const pending = infractions.peekPending(key);
      if (!pending) {
        return interaction.reply({ content: `${NO} This infraction form expired - run \`/infract\` again.`, flags: MessageFlags.Ephemeral });
      }
      if (pending.issuerId !== interaction.user.id) {
        return interaction.reply({ content: `${NO} This isn't your infraction form.`, flags: MessageFlags.Ephemeral });
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const guild = interaction.guild;

      if (!infractions.hasInfractionAccess(interaction.member)) return finish(interaction, `${NO} You no longer have permission to issue infractions.`);

      const target = await guild.members.fetch(pending.targetId).catch(() => null);
      if (!target) return finish(interaction, `${NO} That person is no longer in the server.`);

      const eligibility = await infractions.checkTargetEligibility(guild, interaction.member, target);
      if (!eligibility.ok) return finish(interaction, `${NO} ${eligibility.error}`);
      const rules = await infractions.checkTypeRules(guild.id, target.id, type);
      if (!rules.ok) return finish(interaction, `${NO} ${rules.error}`);

      const reason = interaction.fields.getTextInputValue('reason').trim();
      if (!reason) return finish(interaction, `${NO} A reason is required.`);

      let durationMs = null;
      if (type === 'suspension') {
        const parsed = infractions.parseDuration(interaction.fields.getTextInputValue('duration'));
        if (!parsed.ok) return finish(interaction, `${NO} ${parsed.error} Run \`/infract\` again.`);
        durationMs = parsed.ms;
      }

      let blacklist = false;
      if (type === 'termination') {
        const answer = interaction.fields.getTextInputValue('blacklist').trim().toLowerCase();
        if (['yes', 'y'].includes(answer)) blacklist = true;
        else if (!['no', 'n'].includes(answer)) return finish(interaction, `${NO} For the blacklist question, answer **yes** or **no**. Run \`/infract\` again.`);

        const isManagement = interaction.user.id === guild.ownerId || interaction.member.roles.cache.has(infractions.MANAGEMENT_TEAM_ROLE_ID);
        if (!isManagement) {
          infractions.takePending(key);
          const approval = await submitTerminationRequest(guild, pending, target, reason, blacklist);
          if (!approval.ok) return finish(interaction, `${NO} ${approval.error}`);
          return finish(interaction, `${OK} Termination request sent to <#${infractions.TERMINATION_APPROVAL_CHANNEL_ID}> for Management review. No roles have been changed yet.`);
        }

        infractions.takePending(key);
        const result = await infractions.issueInfraction(guild, {
          issuerId: interaction.user.id, targetId: target.id, type: 'termination', reason, blacklist, evidence: pending.evidence, approvalGranted: true
        });
        if (!result.ok) return finish(interaction, `${NO} ${result.error}`);
        
        // Sync Roblox Demotion/Termination
        const oldRank = getMemberRank(target);
        if (oldRank) {
           await syncRank(target.id, oldRank.id, 'demote').catch(() => null);
        }

        const lines = [`${OK} **Case #${result.doc.caseNumber}** - termination issued to <@${result.doc.userId}>.`];
        if (result.doc.announcementMessageId) lines.push(`[Infraction message](${infractions.messageUrl(guild.id, result.doc.announcementChannelId, result.doc.announcementMessageId)})`);
        if (result.doc.logMessageId) lines.push(`[Log entry](${infractions.messageUrl(guild.id, result.doc.logChannelId, result.doc.logMessageId)})`);
        if (result.warnings.length) lines.push('', ...result.warnings.map(warning => `- ${warning}`));
        return finish(interaction, lines.join('\n'));
      }

      let newRankId = null;
      if (type === 'demotion') {
        newRankId = pending.newRankId;
        const newRank = getRank(newRankId);
        const currentRank = getMemberRank(target);
        if (!newRank || isTeamTag(newRank.id)) return finish(interaction, `${NO} The selected demotion rank is invalid. Run \`/infract\` again.`);
        if (!currentRank || newRank.index <= currentRank.index) return finish(interaction, `${NO} The selected rank is no longer below their current rank. Run \`/infract\` again.`);
      }

      infractions.takePending(key);
      const result = await infractions.issueInfraction(guild, {
        issuerId: interaction.user.id, targetId: target.id, type, reason, durationMs, blacklist,
        newRankId, evidence: pending.evidence
      });
      if (!result.ok) return finish(interaction, `${NO} ${result.error}`);

      // Sync Roblox Demotion
      if (type === 'demotion') {
        const oldRank = getMemberRank(target);
        if (oldRank) {
           await syncRank(target.id, oldRank.id, 'demote').catch(() => null);
        }
      }

      const { doc, followUps, warnings } = result;
      const lines = [`${OK} **Case #${doc.caseNumber}** - ${infractions.numberLabel(doc.type, doc.typeNumber)} issued to <@${doc.userId}>.`];
      if (doc.announcementMessageId) lines.push(`[Infraction message](${infractions.messageUrl(guild.id, doc.announcementChannelId, doc.announcementMessageId)})`);
      if (doc.logMessageId) lines.push(`[Log entry](${infractions.messageUrl(guild.id, doc.logChannelId, doc.logMessageId)})`);
      for (const extra of followUps) lines.push(`Automatically issued **Case #${extra.caseNumber}** - ${infractions.numberLabel(extra.type, extra.typeNumber)}${extra.endsAt ? ` (until <t:${infractions.unix(extra.endsAt)}:R>)` : ''}.`);
      if (warnings.length) lines.push('', ...warnings.map(w => `<:hazard:1516053028258451456> ${w}`));
      return finish(interaction, lines.join('\n'));
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('infraction_voidmodal_'),
    async handle(interaction) {
      const caseNumber = parseInt(interaction.customId.replace('infraction_voidmodal_', ''), 10);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!infractions.hasInfractionAccess(interaction.member)) return finish(interaction, `${NO} You don't have permission to void infractions.`);

      const reason = interaction.fields.getTextInputValue('reason').trim();
      const result = await infractions.voidInfraction(interaction.guild, caseNumber, interaction.user.id, reason);
      if (!result.ok) return finish(interaction, `${NO} ${result.error}`);
      return finish(interaction, `${OK} Case #${caseNumber} voided.${result.release ? `\n${infractions.releaseSummary(result.release)}` : ''}`);
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('infraction_liftmodal_'),
    async handle(interaction) {
      const caseNumber = parseInt(interaction.customId.replace('infraction_liftmodal_', ''), 10);
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (!infractions.hasInfractionAccess(interaction.member)) return finish(interaction, `${NO} You don't have permission to lift infractions.`);

      const reason = interaction.fields.getTextInputValue('reason').trim();
      const result = await infractions.liftInfraction(interaction.guild, caseNumber, interaction.user.id, reason);
      if (!result.ok) return finish(interaction, `${NO} ${result.error}`);
      return finish(interaction, `${OK} Case #${caseNumber} lifted - it stays on their record.${result.release ? `\n${infractions.releaseSummary(result.release)}` : ''}`);
    }
  },
];