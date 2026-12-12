const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { ContainerBuilder, TextDisplayBuilder } = require('discord.js');
const mongoose = require('mongoose');
const MessageStats = require('../models/MessageStats');
const LeaveOfAbsence = require('../models/LeaveOfAbsence');
const { denyMissingRole } = require('../utils/permissions');

const MIN_ROLE = '1482035269480747250';

const D7 = 7 * 24 * 60 * 60 * 1000;
const D21 = 21 * 24 * 60 * 60 * 1000;
const D30 = 30 * 24 * 60 * 60 * 1000;

const hazardEmoji = '<:hazard:1516053028258451456>';

// Best-effort fetch of a channel's history, paginating in batches of 100
// (Discord's per-call limit), up to `maxMessages` as a hard cap. Stops as
// soon as every user ID in `remainingIds` has been found (removing them from
// the set as they're seen) — since MessageStats now covers most members
// most of the time, this usually means zero or one API call instead of
// unconditionally fetching up to 1000 messages (~10 calls) on every run.
async function fetchChannelHistoryUntilCovered(channel, remainingIds, maxMessages = 1000) {
  const found = new Map(); // userId -> most recent createdTimestamp seen
  if (remainingIds.size === 0) return found; // nothing to look for, skip entirely

  let beforeId;
  let fetched = 0;

  try {
    while (fetched < maxMessages && remainingIds.size > 0) {
      const options = { limit: 100 };
      if (beforeId) options.before = beforeId;

      const batch = await channel.messages.fetch(options);
      if (!batch || batch.size === 0) break;

      for (const m of batch.values()) {
        fetched++;
        if (m.author.bot) continue;
        if (remainingIds.has(m.author.id) && !found.has(m.author.id)) {
          found.set(m.author.id, m.createdTimestamp);
          remainingIds.delete(m.author.id); // most recent occurrence already captured, scanning newest-first
        }
      }

      beforeId = batch.last().id;
      if (batch.size < 100) break; // reached the start of the channel
    }
  } catch {
    // Return whatever was found before the failure — partial data is fine.
  }

  return found;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('activity-report')
    .setDescription('Provides a beautifully styled chat recency report.')
    .addRoleOption(o => o.setName('role').setDescription('Role to check').setRequired(true))
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers),

  async execute(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild, channel } = interaction;
    const now = Date.now();

    const baseRole = guild.roles.cache.get(MIN_ROLE);
    if (!baseRole) return interaction.editReply({ content: `${hazardEmoji} Required permission role not found.` });
    if (interaction.member.roles.highest.position < baseRole.position && interaction.user.id !== interaction.guild.ownerId) {
      return denyMissingRole(interaction, MIN_ROLE);
    }

    const targetRole = interaction.options.getRole('role');

    try {
      // guild.members.fetch() has no `role` filter option — passing one is
      // silently ignored and just returns every member in the server (same
      // quirk already documented in rolemembers.js). Fetch everyone, then
      // filter down to actual role holders client-side.
      const allMembers = await guild.members.fetch().catch(() => null);
      if (!allMembers) {
        return interaction.editReply({ content: `${hazardEmoji} Could not fetch server members.` });
      }
      const filteredMembers = allMembers.filter(m => m.roles.cache.has(targetRole.id));
      if (!filteredMembers.size) {
        return interaction.editReply({ content: `${hazardEmoji} No members found holding that role.` });
      }

      // Server-wide last-message lookup, instead of only scanning the last
      // 100 messages of whichever channel the command happens to be run in.
      // This is what actually fixes members reading as inactive when they
      // were active in a different channel.
      const userLastMessageMap = new Map();
      const sourceMap = new Map(); // TEMP DIAGNOSTIC: tracks which source each timestamp came from
      if (mongoose.connection.readyState === 1) {
        const memberIds = [...filteredMembers.keys()];
        const stats = await MessageStats.find({
          guildId: guild.id,
          userId: { $in: memberIds }
        }).catch(() => []);

        for (const stat of stats) {
          userLastMessageMap.set(stat.userId, new Date(stat.lastMessageAt).getTime());
          sourceMap.set(stat.userId, 'MessageStats');
        }
      }

      // Supplementary scan of this channel's history — but only for members
      // MessageStats doesn't already have data for, and stopping as soon as
      // all of them are found (capped at 1000 messages either way). Once
      // MessageStats has matured, this typically means zero API calls at
      // all instead of unconditionally pulling up to 1000 messages.
      const remainingIds = new Set(
        [...filteredMembers.values()]
          .filter(m => !m.user.bot && !userLastMessageMap.has(m.id))
          .map(m => m.id)
      );

      const scannedResults = await fetchChannelHistoryUntilCovered(channel, remainingIds, 1000);
      for (const [userId, timestamp] of scannedResults) {
        userLastMessageMap.set(userId, timestamp);
        sourceMap.set(userId, `channel scan (#${channel.name})`);
      }

      if (process.env.DEBUG_MESSAGE_TRACKING === 'true') {
        // TEMP DIAGNOSTIC LOGGING — prints exactly where each member's
        // "last activity" timestamp came from, to trace the reported mismatch.
        // Set DEBUG_MESSAGE_TRACKING=false in your .env to silence this.
        console.log('--- activity-report trace ---');
        for (const m of filteredMembers.values()) {
          const ts = userLastMessageMap.get(m.id);
          console.log(
            `${m.user.tag} (${m.id}): ${ts ? new Date(ts).toISOString() : 'no data'} | source: ${sourceMap.get(m.id) || 'none'}`
          );
        }
        console.log('--- end trace ---');
      }

      let r7 = 0, r21 = 0, r30 = 0, inactive = 0, onLOA = 0;
      const roster = [];

      // Anyone currently on an approved LOA is exempt from this activity
      // report — one query up front instead of an await per member.
      const now2 = new Date();
      const loaExemptIds = new Set(
        (await LeaveOfAbsence.find({
          guildId: guild.id,
          discordId: { $in: [...filteredMembers.keys()] },
          status: 'approved',
          startsAt: { $lte: now2 },
          endsAt: { $gte: now2 }
        }).catch(() => [])).map(l => l.discordId)
      );

      filteredMembers.forEach(m => {
        if (loaExemptIds.has(m.id)) {
          onLOA++;
          roster.push(`- <@${m.id}> -> <:clock_var_2:1515840425628270653> **On LOA** *(exempt)*`);
          return;
        }

        const lastMsgTime = userLastMessageMap.get(m.id);

        if (!lastMsgTime) {
          inactive++;
          roster.push(`- <@${m.id}> -> <:_offline:1516101632419561643> *No Messages*`);
        } else {
          const timeAgo = now - lastMsgTime;
          const timestampString = `<t:${Math.floor(lastMsgTime / 1000)}:R>`;

          if (timeAgo <= D7) {
            r7++;
            roster.push(`- <@${m.id}> -> <:_active:1516101614229000212> **Active** (${timestampString})`);
          } else if (timeAgo <= D21) {
            r21++;
            roster.push(`- <@${m.id}> -> <:WIFI:1509564205131628704> **Idle** (${timestampString})`);
          } else if (timeAgo <= D30) {
            r30++;
            roster.push(`- <@${m.id}> -> <:_offline:1516101632419561643> **Inactive** (${timestampString})`);
          } else {
            inactive++;
            roster.push(`- <@${m.id}> -> <:hazard:1516053028258451456> **Dormant** (${timestampString})`);
          }
        }
      });

      // LOA-exempt members are shown in the roster but excluded from the
      // percentage breakdown — they didn't go inactive, they're on approved
      // leave, so counting them would understate the real activity rate.
      const total = filteredMembers.size - onLOA;
      const p7 = total > 0 ? ((r7 / total) * 100).toFixed(1) : '0.0';
      const p21 = total > 0 ? ((r21 / total) * 100).toFixed(1) : '0.0';
      const p30 = total > 0 ? ((r30 / total) * 100).toFixed(1) : '0.0';
      const pInactive = total > 0 ? ((inactive / total) * 100).toFixed(1) : '0.0';

      const pages = [];
      const pageSize = 12;
      for (let i = 0; i < roster.length; i += pageSize) {
        pages.push(roster.slice(i, i + pageSize).join('\n'));
      }

      let currentPage = 0;

      const getRow = (pageIdx) => {
        return new ActionRowBuilder().addComponents(
          new ButtonBuilder()
            .setCustomId('prev_report')
            .setLabel('Prev')
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(pageIdx === 0),
          new ButtonBuilder()
            .setCustomId('v2_pill_separator')
            .setLabel(`Page ${pageIdx + 1} / ${pages.length}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
          new ButtonBuilder()
            .setCustomId('next_report')
            .setLabel('Next')
            .setStyle(ButtonStyle.Primary)
            .setDisabled(pageIdx === pages.length - 1)
        );
      };

      // ComponentsV2 layout generator (Internalized buttons)
      const generateContainer = (pageIdx, includeButtons = true) => {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `## Chat Activity Recency Analysis\n` +
              `**Targeted Roster:** <@&${targetRole.id}>  |  **Total Members:** \`${filteredMembers.size}\`${onLOA > 0 ? ` *(${onLOA} exempt — on LOA)*` : ''}\n\n` +
              `### Activity Stages & Percentages\n` +
              `<:_active:1516101614229000212> **1-7 Days**: \`${r7}\` members (${p7}%)\n` +
              `<:WIFI:1509564205131628704> **7-21 Days**: \`${r21}\` members (${p21}%)\n` +
              `<:_offline:1516101632419561643> **21-30 Days**: \`${r30}\` members (${p30}%)\n` +
              `**Dormant / Never**: \`${inactive}\` members (${pInactive}%)\n\n` +
              `### Detailed User Index *(Page ${pageIdx + 1} of ${pages.length})*\n` +
              (pages[pageIdx] || '*None*')
            )
          );

        // Nested ActionRow components immediately inside the V2 Container
        if (includeButtons && pages.length > 1) {
          container.addActionRowComponents(getRow(pageIdx));
        }

        return container;
      };

      // Send container with nested buttons inside the main payload array
      const response = await interaction.editReply({
        components: [generateContainer(0, true).toJSON()],
        flags: MessageFlags.IsComponentsV2
      });

      const collector = response.createMessageComponentCollector({ time: 300000 });

      collector.on('collect', async i => {
        if (i.user.id !== interaction.user.id) {
          return i.reply({ content: `${hazardEmoji} You cannot control this session.`, flags: MessageFlags.Ephemeral });
        }

        if (i.customId === 'prev_report') currentPage--;
        else if (i.customId === 'next_report') currentPage++;
        else return;

        await i.update({
          components: [generateContainer(currentPage, true).toJSON()],
          flags: MessageFlags.IsComponentsV2
        });
      });

      collector.on('end', () => {
        // Strip buttons from the container layout structure upon timeout
        interaction.editReply({
          components: [generateContainer(currentPage, false).toJSON()],
          flags: MessageFlags.IsComponentsV2
        }).catch(() => null);
      });

    } catch (err) {
      console.error(err);
      await interaction.editReply({ content: `${hazardEmoji} Error running the activity report.` });
    }
  }
};