const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const ModCase = require('../models/ModCase');
const { requireConfiguredRole } = require('../utils/permissions');
const { getChannelId } = require('../utils/guildConfig');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('warn')
        .setDescription('Issue an official warning to a member.')
        // Removed setDefaultMemberPermissions so it's visible to @everyone in the UI
        .addUserOption(option => option.setName('target').setDescription('The user to warn').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for the warning').setRequired(true)),

    async execute(interaction) {
        // Per-guild configurable (see /config) — replaces the old hardcoded
        // role list. Owner bypass is built into requireConfiguredRole.
        if (!(await requireConfiguredRole(interaction, 'moderationRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        
        const targetUser = interaction.options.getUser('target');
        const reason = interaction.options.getString('reason');
        const caseId = `WARN-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

        await ModCase.create({
            userId: targetUser.id,
            caseId: caseId,
            moderatorId: interaction.user.id,
            action: 'warn',
            reason: reason,
            timestamp: new Date()
        });

        // Send DM notification
        const dmContainer = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `# <:hazard:1516053028258451456> Server Warning Received\n` +
                    `You have received a formal warning in **${interaction.guild.name}**.\n\n` +
                    `* **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` +
                    `* **<:document:1515840428996562946> Reason:** ${reason}`
                )
            );

        try {
            await targetUser.send({ components: [dmContainer.toJSON()], flags: MessageFlags.IsComponentsV2 });
        } catch (e) {}

        // Route Log Entry — per-guild configured via /config channel-set modLog
        const logChannelId = await getChannelId(interaction.guild.id, 'modLog');
        const logChannel = logChannelId ? await interaction.guild.channels.fetch(logChannelId).catch(() => null) : null;
        if (logChannel) {
            const logLayout = new ContainerBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        `### <:hazard:1516053028258451456> Mod Log: Warning Issued\n` +
                        `* **Target:** <@${targetUser.id}> (\`${targetUser.id}\`)\n` +
                        `* **Moderator:** <@${interaction.user.id}>\n` +
                        `* **Case ID:** \`${caseId}\`\n` +
                        `* **Reason:** ${reason}`
                    )
                );
            await logChannel.send({ components: [logLayout], flags: MessageFlags.IsComponentsV2 });
        }

        const staffConfirmation = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Warning Logged\n* **User:** <@${targetUser.id}>\n* **Case ID:** \`${caseId}\``)
            );
        return await interaction.followUp({ components: [staffConfirmation], flags: MessageFlags.IsComponentsV2 });
    }
};