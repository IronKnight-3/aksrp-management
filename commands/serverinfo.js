const {
    SlashCommandBuilder,
    MessageFlags,
    ContainerBuilder,
    TextDisplayBuilder,
    SeparatorBuilder,
    SeparatorSpacingSize,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder
} = require('discord.js');

// Drop your banner image URLs in here — leave either one as an empty string
// to skip that banner. Note: TextDisplay content doesn't render markdown
// images (`![alt](url)`), so real banners need to go through MediaGallery.
const UPPER_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575038587404501/Arkansas-server-info.png?ex=6b0d6b6c&is=6b0c19ec&hm=ef2afe3f56f4a3830e652f00dfd084b18c1d2093a98c3908f310c0e499db56db&';
const LOWER_BANNER_URL = 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c';

module.exports = {
    data: new SlashCommandBuilder()
        .setName('serverinfo')
        .setDescription('Displays a clean data overview of the guild metrics.'),

    async execute(interaction) {
        await interaction.deferReply(); // Ephemeral is false by default
        const { guild } = interaction;

        if (!guild) {
            return interaction.editReply({
                content: 'Guild context metrics unavailable.',
                flags: MessageFlags.Ephemeral
            });
        }

        // --- Metric Calculations ---
        const totalMembers = guild.memberCount;
        const botCount = guild.members.cache.filter(m => m.user.bot).size || 0;
        const humanCount = totalMembers - botCount;
        const textChannels = guild.channels.cache.filter(c => c.type === 0).size;
        const voiceChannels = guild.channels.cache.filter(c => c.type === 2).size;
        const totalChannels = textChannels + voiceChannels;
        const premiumTier = guild.premiumTier;
        const boostCount = guild.premiumSubscriptionCount || 0;
        const owner = await guild.fetchOwner().catch(() => null);

        const VERIFICATION_LEVEL_NAMES = { 0: 'None', 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Highest' };
        const verificationLevel = VERIFICATION_LEVEL_NAMES[guild.verificationLevel] ?? 'Unknown';
        const boostTierLabel = premiumTier === 0 ? 'No Boost Level' : `Level ${premiumTier}`;

        // --- Build ComponentsV2 Layout ---
        const container = new ContainerBuilder()
            ;

        if (UPPER_BANNER_URL) {
            container.addMediaGalleryComponents(
                new MediaGalleryBuilder().addItems(
                    new MediaGalleryItemBuilder().setURL(UPPER_BANNER_URL)
                )
            );
        }

        container
            // Header & Identity
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `# <:Arkansas_Logo:1576645425304183095>> ${guild.name}\n` +
                    `Overview of this server's current status and membership.\n\n` +
                    `**Server ID:** \`${guild.id}\`\n` +
                    `**Owner:** ${owner ? owner.user.toString() : 'Unknown'}\n` +
                    `**Created:** <t:${Math.floor(guild.createdTimestamp / 1000)}:F> (<t:${Math.floor(guild.createdTimestamp / 1000)}:R>)`
                )
            )
            .addSeparatorComponents(
                new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
            )
            // Population Data
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `### <:cmgt:1516048706707914903> Membership\n` +
                    `**Total Members:** \`${totalMembers}\`\n` +
                    `> **Users:** \`${humanCount}\`\n` +
                    `> **Bots:** \`${botCount}\``
                )
            )
            .addSeparatorComponents(
                new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true)
            )
            // Infrastructure Data
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                    `### <:plane:1515840437091303557> Channels & Boosts\n` +
                    `**Total Channels:** \`${totalChannels}\`\n` +
                    `> **Text:** \`${textChannels}\`  |  **Voice:** \`${voiceChannels}\`\n\n` +
                    `**Boost Status:** ${boostTierLabel} (\`${boostCount}\` boost${boostCount === 1 ? '' : 's'})\n` +
                    `**Verification Level:** \`${verificationLevel}\``
                )
            );

        if (LOWER_BANNER_URL) {
            container.addMediaGalleryComponents(
                new MediaGalleryBuilder().addItems(
                    new MediaGalleryItemBuilder().setURL(LOWER_BANNER_URL)
                )
            );
        }

        return await interaction.editReply({
            components: [container.toJSON()],
            flags: MessageFlags.IsComponentsV2
        });
    }
};