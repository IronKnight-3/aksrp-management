const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('@discordjs/builders');
const ModCase = require('../models/ModCase');
const AutomodCase = require('../models/AutomodCase');
const { requireConfiguredRole } = require('../utils/permissions');

// FIX (automod cases could never be cleared):
// The ID staff see for an approved automod action (alert panel + mod log,
// e.g. AMOD-MXJ6QRF0) lives in the AutomodCase collection — the old version
// of this command only searched ModCase, so every automod ID replied
// "No case found matching ID ...". It now resolves BOTH collections:
//   1. AutomodCase by caseId (the displayed automod ID)
//   2. ModCase by caseId (manual cases, and automod cases approved after
//      the shared.js fix that reuses the automod ID for the ModCase record)
// For automod cases approved BEFORE that fix, the linked ModCase was
// stored under a generated WARN-... / AMOD-TO-... ID. When the automod
// case was approved as a warn/timeout, we also remove the earliest
// matching ModCase for that user created at/after the automod case, and
// name it in the reply so staff can see exactly what was wiped.

module.exports = {
    data: new SlashCommandBuilder()
        .setName('clearcase')
        .setDescription('Remove a case from the database and alert the user.')
        .addStringOption(option => option.setName('id').setDescription('The Case ID to clear').setRequired(true)),

    async execute(interaction) {
        if (!(await requireConfiguredRole(interaction, 'moderationRoles'))) return;

        const id = interaction.options.getString('id').trim().toUpperCase();

        const automodCase = await AutomodCase.findOne({ caseId: id }).catch(() => null);
        const modCase = await ModCase.findOne({ caseId: id }).catch(() => null);

        if (!automodCase && !modCase) {
            const failNotify = new ContainerBuilder()
                .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### <:hazard:1516053028258451456> Error\nNo case found matching ID \`${id}\` in mod cases or automod cases.`));
            return interaction.reply({ components: [failNotify], flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral });
        }

        const targetUserId = (automodCase || modCase).userId;

        // A still-pending automod case may have the member quarantined
        // (roles stripped). Clearing it is effectively a dismissal, so
        // release the quarantine the same way the Dismiss button does —
        // otherwise deleting the record strands them quarantined forever.
        if (automodCase && automodCase.status === 'pending' && automodCase.quarantined) {
            try {
                const { releaseQuarantine } = require('../utils/automod');
                if (typeof releaseQuarantine === 'function') {
                    const member = await interaction.guild.members.fetch(automodCase.userId).catch(() => null);
                    if (member) {
                        await releaseQuarantine(member, `Automod case ${id} cleared via /clearcase`, automodCase.preQuarantineRoles);
                    }
                }
            } catch (err) {
                console.log(`[clearcase] Could not release quarantine for ${automodCase.userId}:`, err.message);
            }
        }

        // Legacy linked ModCase (pre-fix approvals stored it under a
        // generated WARN-/AMOD-TO- ID): approved warn/timeout actions
        // created exactly one ModCase at approval time. kick/ban created
        // none, so there is nothing extra to remove for those.
        let linkedModCase = null;
        if (automodCase && !modCase && automodCase.status === 'approved') {
            const appliedAction = automodCase.finalAction || automodCase.proposedAction;
            if (appliedAction === 'warn' || appliedAction === 'timeout') {
                linkedModCase = await ModCase.findOne({
                    userId: automodCase.userId,
                    action: appliedAction,
                    timestamp: { $gte: automodCase.timestamp || new Date(0) }
                }).sort({ timestamp: 1 }).catch(() => null);
            }
        }

        try {
            const targetUser = await interaction.client.users.fetch(targetUserId).catch(() => null);
            if (targetUser) {
                const dmLayout = new ContainerBuilder()
                    .addTextDisplayComponents(
                        new TextDisplayBuilder().setContent(`### <:confetti:1515840427251597332> Record Structural Update\nAn infraction record on your profile from **${interaction.guild.name}** containing **Case ID:** \`${id}\` has been formally wiped and purged.`)
                    );
                await targetUser.send({ components: [dmLayout], flags: MessageFlags.IsComponentsV2 });
            }
        } catch (dmError) {
            console.log(`Couldn't DM user ${targetUserId}`);
        }

        if (automodCase) await AutomodCase.deleteOne({ _id: automodCase._id });
        if (modCase) await ModCase.deleteOne({ _id: modCase._id });
        if (linkedModCase) await ModCase.deleteOne({ _id: linkedModCase._id });

        const cleared = [`\`${id}\``];
        if (linkedModCase) cleared.push(`linked case \`${linkedModCase.caseId}\``);

        const successNotify = new ContainerBuilder()
            .addTextDisplayComponents(
                new TextDisplayBuilder().setContent(`### <a:checkmark:1482036290022015014> Case Cleared & User Notified\nSuccessfully wiped Case ID ${cleared.join(' and ')} from history log registries.`)
            );

        await interaction.reply({ components: [successNotify], flags: MessageFlags.IsComponentsV2 });
    }
};
