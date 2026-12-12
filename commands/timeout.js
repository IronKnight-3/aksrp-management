const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const ModCase = require('../models/ModCase');
const { requireConfiguredRole } = require('../utils/permissions');
const { getChannelId } = require('../utils/guildConfig');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('timeout')
        .setDescription('Mute/Timeout a member in the server using a preset duration.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(option => option.setName('target').setDescription('The user to timeout').setRequired(true))
        .addIntegerOption(option => 
            option.setName('duration')
                .setDescription('Select a preset duration')
                .setRequired(true)
                .addChoices(
                    { name: '1 Hour', value: 60 },
                    { name: '4 Hours', value: 240 },
                    { name: '12 Hours', value: 720 },
                    { name: '1 Day', value: 1440 },
                    { name: '7 Days', value: 10080 }
                ))
        .addStringOption(option => option.setName('reason').setDescription('Reason for the timeout').setRequired(true)),

    async execute(interaction) {
        // Per-guild configurable (see /config) — replaces the old hardcoded
        // role list. Owner bypass is built into requireConfiguredRole.
        if (!(await requireConfiguredRole(interaction, 'moderationRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const targetUser = interaction.options.getUser('target');
        const durationMinutes = interaction.options.getInteger('duration');
        const reason = interaction.options.getString('reason');
        const caseId = `TO-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

        const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
        if (!member) {
            return await interaction.followUp({ 
                content: '<a:xmark:1482372774684000306> Target member could not be found in this server.', 
                flags: MessageFlags.Ephemeral 
            });
        }

        let durationText = `${durationMinutes} Minutes`;
        if (durationMinutes === 60) durationText = '1 Hour';
        else if (durationMinutes === 240) durationText = '4 Hours';
        else if (durationMinutes === 720) durationText = '12 Hours';
        else if (durationMinutes === 1440) durationText = '1 Day';
        else if (durationMinutes === 10080) durationText = '7 Days';

        try {
            await member.timeout(durationMinutes * 60 * 1000, reason);
        } catch (err) {
            return interaction.followUp({ content: `<a:xmark:1482372774684000306> Discord could not apply the timeout: ${err.message}`, flags: MessageFlags.Ephemeral });
        }

        let caseRecorded = true;
        try {
            await ModCase.create({ userId: targetUser.id, caseId, moderatorId: interaction.user.id, action: 'timeout', reason, timestamp: new Date() });
        } catch (err) {
            caseRecorded = false;
            console.error('DB Error saving timeout case:', err);
        }

        const dmContainer = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `# <:hazard:1516053028258451456> Server Timeout Applied\n` +
                    `You have been placed in a temporary timeout in **${interaction.guild.name}**.\n\n` +
                    `* **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` +
                    `* **<:clock_var_2:1515840425628270653> Duration:** \`${durationText}\`\n` +
                    `* **<:document:1515840428996562946> Reason:** ${reason}`
                )
            );

        let dmSent = false;
        try {
            await targetUser.send({ components: [dmContainer.toJSON()], flags: MessageFlags.IsComponentsV2 });
            dmSent = true;
        } catch (e) {}

        // Moderation Logging Integration — per-guild configured via /config channel-set modLog
        const modLogId = await getChannelId(interaction.guild.id, 'modLog');
        const logChannel = modLogId ? await interaction.guild.channels.fetch(modLogId).catch(() => null) : null;
        if (logChannel) {
            const logContainer = new ContainerBuilder()
                 // Standard blue moderation tracking theme color
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        `### <:hazard:1516053028258451456> Moderation Log: Timeout Issued\n` +
                        `* **Target User:** <@${targetUser.id}> (\`${targetUser.id}\`)\n` +
                        `* **Moderator:** <@${interaction.user.id}>\n` +
                        `* **Duration:** \`${durationText}\`\n` +
                        `* **Case ID:** \`${caseId}\`\n` +
                        `* **Reason:** ${reason}`
                    )
                );
            await logChannel.send({ components: [logContainer.toJSON()], flags: MessageFlags.IsComponentsV2 }).catch(err => console.error('Timeout log send failed:', err.message));
        }

        const staffConfirmation = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `### <a:checkmark:1482036290022015014> Timeout Action Executed\n` +
                    `* **User:** <@${targetUser.id}>\n` +
                    `* **Duration Selected:** \`${durationText}\`\n` +
                    `* **Case ID:** \`${caseId}\`\n` +
                    (caseRecorded ? '' : '* **Warning:** The action succeeded, but its database case could not be saved.\n') +
                    `* **DM Delivered:** ${dmSent ? '<a:checkmark:1482036290022015014> Yes' : '<a:xmark:1482372774684000306> No (DMs Locked)'}`
                )
            );

        return await interaction.followUp({ components: [staffConfirmation], flags: MessageFlags.IsComponentsV2 });
    }
};
