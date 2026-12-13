const { MessageFlags, ContainerBuilder, TextDisplayBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, MediaGalleryBuilder, MediaGalleryItemBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const PlayerReport = require('../../../models/PlayerReport');
const watchdogVision = require('../../../utils/watchdog');
const erlcPunishments = require('../../../utils/erlcPunishments');
const axios = require('axios'); // Using axios if you have it, otherwise native fetch

const REPORT_LOG_CHANNEL_ID = '1503011051011051551';

function ephemeralEmbed(text, isError = false) {
  return {
    components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`${isError ? '<a:xmark:1482372774684000306> ' : '<a:checkmark:1482036290022015014> '}${text}`))],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral
  };
}

module.exports = [
  {
    match: i => i.customId === 'report_submit_modal',
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const reportedUsername = interaction.fields.getTextInputValue('reported_username');
      const rule = interaction.fields.getTextInputValue('rule_broken');
      const desc = interaction.fields.getTextInputValue('description');
      const evidence = interaction.fields.getTextInputValue('evidence');

      // Resolve Roblox ID
      let robloxId = 'Unknown';
      let robloxProfile = 'Unknown';
      try {
        const res = await fetch(`https://users.roblox.com/v1/usernames/users`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ usernames: [reportedUsername], excludeBannedUsers: true })
        });
        const data = await res.json();
        if (data.data && data.data.length > 0) {
          robloxId = data.data[0].id;
          robloxProfile = `https://www.roblox.com/users/${robloxId}/profile`;
        }
      } catch (e) { }

      const report = await PlayerReport.create({
        guildId: interaction.guild.id,
        submitterId: interaction.user.id,
        reportedRobloxId: robloxId,
        reportedRobloxName: reportedUsername,
        reason: `${rule} - ${desc}`,
        evidence: evidence,
        status: 'pending'
      });

      // Vision-check the evidence screenshot when the submitter linked an
      // image and Groq vision is configured (GROQ_API_KEY on the host).
      // Best-effort: any failure just leaves the report without a note.
      let visionNote = null;
      const imgMatch = String(evidence || '').match(/https?:\/\/[^\s)]+/);
      const imgUrl = imgMatch && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(imgMatch[0]) ? imgMatch[0] : null;
      if (imgUrl && process.env.GROQ_API_KEY) {
        visionNote = await watchdogVision.analyzeReportScreenshot(imgUrl, `${rule} - ${desc}`.slice(0, 200)).catch(() => null);
        if (visionNote) { report.visionNote = visionNote; await report.save().catch(() => null); }
      }

      const logChannel = await interaction.guild.channels.fetch(REPORT_LOG_CHANNEL_ID).catch(() => null);
      if (logChannel) {
        const container = new ContainerBuilder()
          .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1579513889849221170/Arkansas_Banner11.png?ex=6b181c71&is=6b16caf1&hm=ed872ce1880381daf6b19b5effff6acc8c2d61e9f5de4846a15e6327cbcd97f7')))
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(
            `##  <:Arkansas_Logo:1576645425304183095>  AKSRP Player report\n` +
            `-# CC: <@&1459609014873620795> \n` +
            `New player report submitted:\n` +
            `- Submitted by: <@${interaction.user.id}> \n` +
            `- Roblox user: [${interaction.user.username}](https://www.roblox.com/search/users?keyword=${interaction.user.username})\n\n` +
            `### Report: \n` +
            `- Reported user: ${reportedUsername}\n` +
            `- Roblox account: [${reportedUsername}](${robloxProfile}) \n` +
            `- Reported for: **${rule}**\n` +
            `- Description: ${desc}\n` +
            `- Proof: ||${evidence}|| ` +
            (visionNote ? `\n- AI vision check: ${visionNote}` : '')
          ))
          .addActionRowComponents(new ActionRowBuilder().addComponents(
            new ButtonBuilder().setCustomId(`report_approve_${report._id}`).setLabel('Approve report').setStyle(ButtonStyle.Success).setEmoji({ id: '1482036290022015014', name: 'checkmark', animated: true }),
            new ButtonBuilder().setCustomId(`report_deny_${report._id}`).setLabel('Deny report').setStyle(ButtonStyle.Danger).setEmoji({ id: '1482372774684000306', name: 'xmark', animated: true }),
            new ButtonBuilder().setCustomId(`report_ticket_${report._id}`).setLabel('Open a ticket with submitter').setStyle(ButtonStyle.Secondary).setEmoji({ id: '1509567078250582056', name: 'shield' })
          ))
          .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
          .addMediaGalleryComponents(new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b17fec3&is=6b16ad43&hm=509c5b94e9fedb98c6a34a648821522d8616432d3594c51fc35b3616a5960dc7')));

        const msg = await logChannel.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
        report.staffMessageId = msg.id;
        await report.save();
      }

      return interaction.editReply(ephemeralEmbed('Your report has been submitted to the staff team. Thank you.'));
    }
  },
  {
    match: i => i.customId.startsWith('report_approve_modal_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      
      const reportId = interaction.customId.replace('report_approve_modal_', '');
      const type = interaction.fields.getTextInputValue('punishment_type').toLowerCase();
      const reason = interaction.fields.getTextInputValue('reason');

      if (!['warning', 'kick', 'ban', 'bolo'].includes(type)) {
        return interaction.editReply(ephemeralEmbed('Invalid punishment type. Must be Warning, Kick, Ban, or BOLO.', true));
      }

      const report = await PlayerReport.findById(reportId);
      if (!report) return interaction.editReply(ephemeralEmbed('Report not found.', true));
      // Already decided (e.g. from the web dashboard Staff Panel) — never
      // apply the punishment twice.
      if (report.status !== 'pending') return interaction.editReply(ephemeralEmbed(`This report was already ${report.status}${report.reviewedById ? ` by <@${report.reviewedById}>` : ''}.`, true));

      // Execute ER:LC Punishment
      const result = await erlcPunishments.createPunishment(interaction.client, interaction.guild, {
        type: type,
        targetRaw: report.reportedRobloxName,
        reason: reason,
        loggedByUsername: interaction.user.username,
        loggedById: interaction.user.id,
        executeInGameAction: true
      });

      if (!result) {
        return interaction.editReply(ephemeralEmbed('Failed to apply punishment. Check console.', true));
      }

      report.status = 'approved';
      report.reviewedById = interaction.user.id;
      report.reviewReason = reason;
      report.punishmentType = type;
      await report.save();

      // DM Submitter
      const submitter = await interaction.client.users.fetch(report.submitterId).catch(() => null);
      if (submitter) {
        const dmContainer = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `<a:checkmark:1482036290022015014> **Report Approved**\nYour report against **${report.reportedRobloxName}** has been approved and action has been taken.\n> **Punishment:** ${type.toUpperCase()}\n> **Reason:** ${reason}`
        ));
        await submitter.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }

      // Update Staff Message
      if (report.staffMessageId) {
        const channel = await interaction.guild.channels.fetch(REPORT_LOG_CHANNEL_ID).catch(() => null);
        const msg = await channel.messages.fetch(report.staffMessageId).catch(() => null);
        if (msg) {
          await msg.edit({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Report Approved\nApproved by <@${interaction.user.id}>.\nPunishment: **${type.toUpperCase()}**\nReason: ${reason}`))], flags: MessageFlags.IsComponentsV2 });
        }
      }

      return interaction.editReply(ephemeralEmbed('Report approved and punishment applied.'));
    }
  },
  {
    match: i => i.customId.startsWith('report_deny_modal_'),
    async handle(interaction) {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      
      const reportId = interaction.customId.replace('report_deny_modal_', '');
      const reason = interaction.fields.getTextInputValue('reason');

      const report = await PlayerReport.findById(reportId);
      if (!report) return interaction.editReply(ephemeralEmbed('Report not found.', true));
      if (report.status !== 'pending') return interaction.editReply(ephemeralEmbed(`This report was already ${report.status}${report.reviewedById ? ` by <@${report.reviewedById}>` : ''}.`, true));

      report.status = 'denied';
      report.reviewedById = interaction.user.id;
      report.reviewReason = reason;
      await report.save();

      // DM Submitter
      const submitter = await interaction.client.users.fetch(report.submitterId).catch(() => null);
      if (submitter) {
        const dmContainer = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `<a:xmark:1482372774684000306> **Report Denied**\nYour report against **${report.reportedRobloxName}** has been reviewed and denied.\n> **Reason:** ${reason}`
        ));
        await submitter.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
      }

      // Update Staff Message
      if (report.staffMessageId) {
        const channel = await interaction.guild.channels.fetch(REPORT_LOG_CHANNEL_ID).catch(() => null);
        const msg = await channel.messages.fetch(report.staffMessageId).catch(() => null);
        if (msg) {
          await msg.edit({ components: [new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <a:xmark:1482372774684000306> Report Denied\nDenied by <@${interaction.user.id}>.\nReason: ${reason}`))], flags: MessageFlags.IsComponentsV2 });
        }
      }

      return interaction.editReply(ephemeralEmbed('Report denied and submitter notified.'));
    }
  }
];