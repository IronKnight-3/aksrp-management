const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const ModCase = require('../models/ModCase');
const { requireConfiguredRole } = require('../utils/permissions');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('kick')
        .setDescription('Kick a member from the server.')
        // Removed setDefaultMemberPermissions so it is visible to everyone in the UI
        .addUserOption(option => option.setName('target').setDescription('The user to kick').setRequired(true))
        .addStringOption(option => option.setName('reason').setDescription('Reason for the kick').setRequired(true)),

    async execute(interaction) {
        // Per-guild configurable (see /config) — replaces the old hardcoded
        // role list. Owner bypass is built into requireConfiguredRole.
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        const targetUser = interaction.options.getUser('target');
        const reason = interaction.options.getString('reason');
        const caseId = `KICK-${Math.random().toString(36).substring(2, 7).toUpperCase()}`;

        const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);
        if (!member) {
            return await interaction.followUp({ content: '<a:xmark:1482372774684000306> Target member could not be found in this server.' });
        }

        try {
            await member.kick(reason);
        } catch (err) {
            return interaction.followUp({ content: `<a:xmark:1482372774684000306> Discord could not kick this user: ${err.message}`, flags: MessageFlags.Ephemeral });
        }

        let caseRecorded = true;
        try {
            await ModCase.create({ userId: targetUser.id, caseId, moderatorId: interaction.user.id, action: 'kick', reason, timestamp: new Date() });
        } catch (err) {
            caseRecorded = false;
            console.error('DB Error saving kick case:', err);
        }

        const dmContainer = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `# <:hazard:1516053028258451456> Removed From Server\n` +
                    `You have been kicked from **${interaction.guild.name}**.\n\n` +
                    `* **<:folder:1509564562322751719> Case ID:** \`${caseId}\`\n` +
                    `* **<:document:1515840428996562946> Reason:** ${reason}`
                )
            );

        let dmSent = false;
        try {
            await targetUser.send({ components: [dmContainer.toJSON()], flags: MessageFlags.IsComponentsV2 });
            dmSent = true;
        } catch (e) {}

        const staffConfirmation = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `### <a:checkmark:1482036290022015014> Kick Action Executed\n` +
                    `* **User:** **${targetUser.username}** (\`${targetUser.id}\`)\n` +
                    `* **Case ID:** \`${caseId}\`\n` +
                    (caseRecorded ? '' : '* **Warning:** The action succeeded, but its database case could not be saved.\n') +
                    `* **DM Delivered:** ${dmSent ? '<a:checkmark:1482036290022015014> Yes' : '<a:xmark:1482372774684000306> No'}`
                )
            );

        return await interaction.followUp({ components: [staffConfirmation], flags: MessageFlags.IsComponentsV2 });
    }
};
