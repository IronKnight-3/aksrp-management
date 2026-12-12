const { SlashCommandBuilder, MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const shifts = require('../utils/shifts');
const Shift = require('../models/Shift');
const { denyMissingRole } = require('../utils/permissions');

function statusContainer(accentColor, title, body) {
  return new ContainerBuilder()
    .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### ${title}\n${body}`));
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('shift')
    .setDescription('Manage staff shifts and review weekly shift and trainer quotas.')
    .addSubcommand(sub =>
      sub.setName('manage')
        .setDescription('Open your shift control panel — go on duty, take a break, or end your shift.'))
    .addSubcommand(sub => sub.setName('leaderboard').setDescription('See this week\'s shift time for all staff.'))
    .addSubcommand(sub =>
      sub.setName('history')
        .setDescription('View past shift sessions for yourself, or (admins) another staff member.')
        .addUserOption(o => o.setName('staff').setDescription('Whose history to view (defaults to you)').setRequired(false)))
    .addSubcommand(sub =>
      sub.setName('admin')
        .setDescription('Open an admin panel to add/remove shift time or force-end a staff member\'s shift.')
        .addUserOption(o => o.setName('staff').setDescription('The staff member to manage').setRequired(true))),

  async execute(interaction) {
    const sub = interaction.options.getSubcommand();

    if (sub === 'admin') {
      if (!interaction.member.roles.cache.has(shifts.SHIFT_ADMIN_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, shifts.SHIFT_ADMIN_ROLE_ID);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const target = interaction.options.getUser('staff');
      const panel = await shifts.buildAdminPanel(interaction.guild, target.id, interaction.user.id);
      return interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });
    }

    if (sub === 'leaderboard') {
      if (!interaction.member.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID) && !interaction.member.roles.cache.has(shifts.TRAINER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, shifts.SHIFT_ELIGIBLE_ROLE_ID);
      }

      await interaction.deferReply();

      const weekStart = shifts.getWeekStart();
      const weekEnd = shifts.getWeekEnd(weekStart);
      const role = interaction.guild.roles.cache.get(shifts.SHIFT_ELIGIBLE_ROLE_ID);
      const trainerRole = interaction.guild.roles.cache.get(shifts.TRAINER_ROLE_ID);
      if (!role && !trainerRole) {
        return interaction.editReply({
          components: [statusContainer(0xED4245, '<a:xmark:1482372774684000306> Role Not Found', '> The shift-eligible role could not be found.')],
          flags: MessageFlags.IsComponentsV2
        });
      }

      await interaction.guild.members.fetch();
      const entries = [];
      const trackedMembers = new Map();
      for (const member of role?.members.values() || []) trackedMembers.set(member.id, member);
      for (const member of trainerRole?.members.values() || []) trackedMembers.set(member.id, member);
      for (const member of trackedMembers.values()) {
        const totalMs = await shifts.getWeeklyTotalMs(interaction.guild.id, member.id, weekStart, weekEnd);
        const isTrainer = member.roles.cache.has(shifts.TRAINER_ROLE_ID);
        const trainingCount = isTrainer ? await shifts.getWeeklyTrainingCount(interaction.guild.id, member.id, weekStart, weekEnd) : 0;
        const metQuota = totalMs >= shifts.WEEKLY_QUOTA_MS && (!isTrainer || trainingCount >= shifts.TRAINER_WEEKLY_TRAINING_QUOTA);
        entries.push({ id: member.id, totalMs, trainingCount, isTrainer, metQuota });
      }
      entries.sort((a, b) => b.totalMs - a.totalMs);

      const lines = entries.length === 0
        ? ['*No staff hold the shift-eligible role yet.*']
        : await Promise.all(entries.map(async (e, i) => {
            const badge = e.metQuota ? '<a:checkmark:1482036290022015014>' : '<a:xmark:1482372774684000306>';
            const trainingLine = e.isTrainer ? ` · Training **${Math.min(e.trainingCount, shifts.TRAINER_WEEKLY_TRAINING_QUOTA)}/${shifts.TRAINER_WEEKLY_TRAINING_QUOTA}**` : '';
            return `\`#${i + 1}\` <@${e.id}> — **${shifts.formatDuration(e.totalMs)}**${trainingLine} ${badge}`;
          }));

      const container = new ContainerBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(
          `### <:shield1:1515840442023805089> Shift Leaderboard\n` +
          `-# Week of <t:${Math.floor(weekStart.getTime() / 1000)}:D> · Shift quota: ${shifts.formatDuration(shifts.WEEKLY_QUOTA_MS)}/week · Trainers: ${shifts.TRAINER_WEEKLY_TRAINING_QUOTA} completed training/week\n\n` +
          lines.join('\n')
        ));

      return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
    }

    if (sub === 'history') {
      const target = interaction.options.getUser('staff') || interaction.user;
      if (target.id !== interaction.user.id && !interaction.member.roles.cache.has(shifts.SHIFT_ADMIN_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
        return denyMissingRole(interaction, shifts.SHIFT_ADMIN_ROLE_ID);
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      const records = await Shift.find({ guildId: interaction.guild.id, discordId: target.id })
        .sort({ startedAt: -1 })
        .limit(10);

      if (records.length === 0) {
        return interaction.editReply({
          components: [statusContainer(0x5865F2, '<:document:1515840428996562946> Shift History', `> <@${target.id}> has no recorded shifts.`)],
          flags: MessageFlags.IsComponentsV2
        });
      }

      const lines = records.map(r => {
        const dateStr = `<t:${Math.floor(r.startedAt.getTime() / 1000)}:d>`;
        if (r.source === 'admin_add' || r.source === 'admin_remove') {
          const sign = r.durationMs >= 0 ? '+' : '-';
          return `${dateStr} — **${sign}${shifts.formatDuration(Math.abs(r.durationMs))}** manual adjustment${r.adjustedReason ? ` — ${r.adjustedReason}` : ''} (by <@${r.adjustedBy}>)`;
        }
        if (r.status !== 'ended') {
          return `${dateStr} — *(ongoing, ${r.status})*`;
        }
        const durationLabel = shifts.formatDuration(r.durationMs);
        const sourceLabel = r.source === 'ingame' ? 'in-game' : r.source === 'admin_force_end' ? `force-ended by <@${r.adjustedBy}>` : 'Discord';
        return `${dateStr} — **${durationLabel}** (${sourceLabel})`;
      });

      return interaction.editReply({
        components: [statusContainer(
          0x5865F2,
          `<:document:1515840428996562946> Shift History — ${target.username}`,
          `${lines.join('\n')}\n\n-# Showing the ${records.length} most recent record(s).`
        )],
        flags: MessageFlags.IsComponentsV2
      });
    }

    // manage
    if (!interaction.member.roles.cache.has(shifts.SHIFT_ELIGIBLE_ROLE_ID) && !interaction.member.roles.cache.has(shifts.TRAINER_ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, shifts.SHIFT_ELIGIBLE_ROLE_ID);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const panel = await shifts.buildManagePanel(interaction.guild, interaction.user.id);
    return interaction.editReply({ components: panel.components, flags: MessageFlags.IsComponentsV2 });
  }
};
