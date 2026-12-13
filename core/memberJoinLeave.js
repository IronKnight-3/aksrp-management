const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ContainerBuilder, MessageFlags, Partnership, TextDisplayBuilder, client, mongoose, quarantineMember } = require('./shared');

// ── Guild member add (auto-assign unverified role) ───────────────────────────
client.on('guildMemberAdd', async (member) => {
  try {
    const { UNVERIFIED_ROLE_ID } = require('../commands/verification');
    await member.roles.add(UNVERIFIED_ROLE_ID, 'Auto-assigned on join, pending Roblox verification').catch(err => {
      console.error('Failed to assign unverified role on join:', err.message);
    });
  } catch (err) {
    console.error('guildMemberAdd verification role fault:', err);
  }

  try {
    const { trackJoinAndCheckRaid, handleSuspiciousJoin } = require('../utils/antiraid');
    const { performLockdown } = require('../commands/lockdown');

    await trackJoinAndCheckRaid(member, {
      onRaidDetected: (guild) => performLockdown(guild, 'lock')
    });

    await handleSuspiciousJoin(member, { quarantineMember });
  } catch (err) {
    console.error('Anti-raid join tracking fault:', err);
  }

  // Join-time alt check: if this member's linked Roblox account is shared
  // with other Discord accounts and any of them is blacklisted/banned,
  // flag it to the watchdog channel (ban-evasion heads-up for staff).
  try {
    if (mongoose.connection.readyState === 1) {
      const Verification = require('../models/Verification');
      const StaffBlacklist = require('../models/StaffBlacklist');
      const TicketBlacklist = require('../models/TicketBlacklist');
      const ModCase = require('../models/ModCase');
      const mine = await Verification.findOne({ discordId: member.id }).select('robloxId').lean().catch(() => null);
      if (mine?.robloxId) {
        const others = await Verification.find({ robloxId: String(mine.robloxId), discordId: { $ne: member.id } }).select('discordId').lean().catch(() => []);
        const otherIds = [...new Set((others || []).map((o) => String(o.discordId)).filter(Boolean))];
        if (otherIds.length) {
          const checkIds = [member.id, ...otherIds];
          const [sb, tb, mc] = await Promise.all([
            StaffBlacklist.find({ discordId: { $in: checkIds } }).select('discordId').lean().catch(() => []),
            TicketBlacklist.find({ $or: [{ discordId: { $in: checkIds } }, { userId: { $in: checkIds } }] }).lean().catch(() => []),
            ModCase.find({ userId: { $in: checkIds }, action: 'ban' }).select('userId').lean().catch(() => []),
          ]);
          const badIds = new Set([
            ...(sb || []).filter((x) => x.active !== false).map((x) => String(x.discordId)),
            ...(tb || []).map((x) => String(x.discordId || x.userId)),
            ...(mc || []).map((x) => String(x.userId)),
          ]);
          const guildBannedIds = [];
          for (const oid of otherIds) {
            const ban = await member.guild.bans.fetch(oid).catch(() => null);
            if (ban) guildBannedIds.push(oid);
          }
          if (badIds.size || guildBannedIds.length) {
            const { resolveWatchdogChannel } = require('../utils/watchdog');
            const { channel } = await resolveWatchdogChannel(client, member.guild).catch(() => ({}));
            if (channel) {
              const container = new ContainerBuilder().addTextDisplayComponents(
                new TextDisplayBuilder().setContent(
                  `<:hazard:1516053028258451456> **Join-time alt flag — ${member.user.username}**
` +
                  `> <@${member.id}> joined with Roblox ID \`${mine.robloxId}\`, which is also linked to: ${otherIds.map((id) => `<@${id}>`).join(', ')}
` +
                  (badIds.size ? `> **Blacklisted/banned links:** ${[...badIds].map((id) => `<@${id}>`).join(', ')}
` : '') +
                  (guildBannedIds.length ? `> **Currently banned from this server:** ${guildBannedIds.map((id) => `<@${id}>`).join(', ')}
` : '') +
                  `-# Automated join-time alt check (shared Roblox link graph). Review before assigning roles.`
                )
              );
              await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
            }
          }
        }
      }
    }
  } catch (err) {
    console.error('join-time alt check fault:', err.message);
  }

  try {
    const WELCOME_CHANNEL_ID = '1459609015381131430';
    const welcomeChannel = await member.guild.channels.fetch(WELCOME_CHANNEL_ID).catch(() => null);

    if (welcomeChannel) {
      // No  call at all — this is what removes the left-side
      // color bar entirely, per the request for "no sidebar color".
      const welcomeContainer = new ContainerBuilder()
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(
            `# <:cheers:1515840421727834214> Welcome to Arkansas State Roleplay!\n\n` +
            `Glad to have you here, ${member.user.toString()}! Head over to verification to get started.`
          )
        )
        .addActionRowComponents(
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('welcome_member_count_display')
              .setLabel(`${member.guild.memberCount.toLocaleString()} Members`)
              .setStyle(ButtonStyle.Secondary)
              .setEmoji({ id: '1509563971190001764', name: 'members' })
              .setDisabled(true)
          )
        );

      await welcomeChannel.send({ components: [welcomeContainer], flags: MessageFlags.IsComponentsV2 }).catch(err => {
        console.error('Failed to send welcome message:', err.message);
      });
    }
  } catch (err) {
    console.error('Welcomer fault:', err);
  }
});

// ── Guild member remove (partnership representative cleanup) ────────────────
client.on('guildMemberRemove', async (member) => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    // This bot deployment manages one configured partnership server. Ignore
    // member departures from any other guild the bot may also be in.
    if (process.env.GUILD_ID && member.guild.id !== process.env.GUILD_ID) return;

    const partnershipFilter = {
      representativeId: member.id,
      $or: [
        { guildId: member.guild.id },
        ...(process.env.GUILD_ID === member.guild.id ? [{ guildId: { $exists: false } }] : [])
      ]
    };
    const activePartnerships = await Partnership.find(partnershipFilter);
    for (const data of activePartnerships) {
      const channel = await member.guild.channels.fetch(data.channelId).catch(() => null);
      if (channel) {
        const targetMsg = await channel.messages.fetch(data.messageId).catch(() => null);
        if (targetMsg) {
          await targetMsg.delete().catch(err => {
            console.error(`[Partnership] Could not remove listing ${data.partnershipId} after its representative left:`, err.message);
          });
        }
      }
      if (data.logMessageId) {
        const logChannel = await member.guild.channels.fetch(data.logChannelId).catch(() => null);
        const logMessage = logChannel ? await logChannel.messages.fetch(data.logMessageId).catch(() => null) : null;
        if (logMessage) {
          const { buildPartnershipLogContainer } = require('../commands/partner');
          await logMessage.edit({
            components: [buildPartnershipLogContainer({ record: data, status: 'representative_left' })],
            allowedMentions: { parse: [] }
          }).catch(err => {
            console.error(`[Partnership] Could not close management log ${data.partnershipId} after its representative left:`, err.message);
          });
        }
      }
      await Partnership.deleteOne({ _id: data._id });
      console.log(`[Partnership] Removed ${data.partnershipId}; representative ${member.id} left ${member.guild.name}.`);
    }
  } catch (e) {
    console.error('[Partnership] Failed to clean up a listing after its representative left:', e);
  }
});
