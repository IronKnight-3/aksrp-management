const { SlashCommandBuilder, MessageFlags } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const { requireConfiguredRole } = require('../utils/permissions');
const { getChannelId, getGuildConfig } = require('../utils/guildConfig');

module.exports = {
    data: new SlashCommandBuilder()
        .setName('unban')
        .setDescription('Unban a user from the guild and send them a rejoin invite link.')
        .addStringOption(option => option.setName('id').setDescription('The user ID to unban').setRequired(true)),

    async execute(interaction) {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });

        // Per-guild configurable (see /config) — replaces the old hardcoded
        // AUTHORIZED_ROLES list. Owner bypass is built into requireConfiguredRole.
        if (!(await requireConfiguredRole(interaction, 'highModRoles'))) return;

        const targetId = interaction.options.getString('id');

        try {
            const banAuth = await interaction.guild.bans.fetch(targetId).catch(() => null);
            if (!banAuth) {
                return await interaction.followUp({ content: '<a:xmark:1482372774684000306> Target ID is not banned or invalid.', flags: MessageFlags.Ephemeral });
            }

            const targetUser = await interaction.client.users.fetch(targetId).catch(() => null);
            let dmSent = false;

            if (targetUser) {
                const config = await getGuildConfig(interaction.guild.id);
                const inviteLink = config.settings?.serverInviteLink;
                const dmUnbanLayout = new ContainerBuilder()
                    .addTextDisplayComponents(
                        new TextDisplayBuilder().setContent(
                            `# <:confetti:1515840427251597332> Server Unban Notification\n` +
                            `You have been formally unbanned from **${interaction.guild.name}**.\n\n` +
                            (inviteLink
                                ? `You are welcome to return to the community using the link below:\n<:developerr:1516086278142300210> **Join Here:** ${inviteLink}`
                                : `You're welcome to return to the community — ask a staff member for an invite link.`)
                        )
                    );

                try {
                    await targetUser.send({ components: [dmUnbanLayout.toJSON()], flags: MessageFlags.IsComponentsV2 });
                    dmSent = true;
                } catch (e) {
                    console.log(`Could not DM user ${targetId} because their DMs are locked.`);
                }
            }

            await interaction.guild.bans.remove(targetId, `Manually unbanned by ${interaction.user.tag}`);
            
            const modLogId = await getChannelId(interaction.guild.id, 'modLog');
            const logChannel = modLogId ? await interaction.guild.channels.fetch(modLogId).catch(() => null) : null;
            if (logChannel) {
                const logLayout = new ContainerBuilder()
                    .addTextDisplayComponents(
                        new TextDisplayBuilder().setContent(
                            `### <:hazard:1516053028258451456> Mod Log: User Unbanned\n` +
                            `* **Target User:** ${targetUser ? `<@${targetUser.id}>` : `\`${targetId}\``} (\`${targetId}\`)\n` +
                            `* **Moderator:** <@${interaction.user.id}>\n` +
                            `* **DM Invite Delivered:** ${dmSent ? '<a:checkmark:1482036290022015014> Yes' : '<a:xmark:1482372774684000306> No (DMs Locked)'}`
                        )
                    );
                await logChannel.send({ components: [logLayout], flags: MessageFlags.IsComponentsV2 });
            }

            return await interaction.followUp({ 
                content: `<a:checkmark:1482036290022015014> User successfully unbanned. DM Notification: ${dmSent ? 'Delivered' : 'Failed/Locked'}`, 
                flags: MessageFlags.Ephemeral 
            });
        } catch (e) {
            return await interaction.followUp({ content: `An error occurred while executing the unban: ${e.message}`, flags: MessageFlags.Ephemeral });
        }
    }
};