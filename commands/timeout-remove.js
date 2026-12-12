const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const ModCase = require('../models/ModCase');
const { requireConfiguredRole } = require('../utils/permissions');
const { getChannelId } = require('../utils/guildConfig');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('timeout-remove')
        .setDescription('Remove timeout from a user.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
        .addUserOption(option => option.setName('target').setDescription('The user to untimeout').setRequired(true)),

    async execute(interaction) {
        if (!(await requireConfiguredRole(interaction, 'moderationRoles'))) return;

        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const targetUser = interaction.options.getUser('target');
        const member = await interaction.guild.members.fetch(targetUser.id).catch(() => null);

        if (!member) return interaction.followUp({ content: '<a:xmark:1482372774684000306> Target not found.', flags: MessageFlags.Ephemeral });

        try {
            await member.timeout(null, `Timeout removed by ${interaction.user.tag}`);
        } catch (err) {
            return interaction.followUp({ content: `<a:xmark:1482372774684000306> Discord could not remove the timeout: ${err.message}`, flags: MessageFlags.Ephemeral });
        }

        // Route Log Entry — per-guild configured via /config channel-set modLog
        const modLogId = await getChannelId(interaction.guild.id, 'modLog');
        const logChannel = modLogId ? await interaction.guild.channels.fetch(modLogId).catch(() => null) : null;
        if (logChannel) {
            const logLayout = new ContainerBuilder()
                .addTextDisplayComponents(
                    new TextDisplayBuilder().setContent(
                        `### <:hazard:1516053028258451456> Mod Log: Timeout Removed\n` +
                        `* **Target:** <@${targetUser.id}> (\`${targetUser.id}\`)\n` +
                        `* **Moderator:** <@${interaction.user.id}>`
                    )
                );
            await logChannel.send({ components: [logLayout], flags: MessageFlags.IsComponentsV2 });
        }

        return interaction.followUp({ content: '<a:checkmark:1482036290022015014> Timeout removed successfully.', flags: MessageFlags.Ephemeral });
    }
};
