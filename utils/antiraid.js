const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, MessageFlags } = require('discord.js');
const botState = require('./botState');
const botControl = require('./botControl');

// Raid mode can also be toggled from the dashboard (Administration →
// Discord), which writes the BotControl document + locks channels via
// REST. Sync that DB flag into the in-memory state before acting, so a
// dashboard-enabled raid quarantines joiners and a dashboard-disabled
// raid stops immediately. Auto-detected raids write by=null, so the
// sync-off only fires on an explicit human toggle (by set).
async function syncDashboardRaid(guildId) {
  try {
    const control = await botControl.getBotControl(guildId);
    if (control.raidMode.active && !botState.raidMode.active) {
      botState.raidMode = {
        active: true,
        since: control.raidMode.since || Date.now(),
        triggeredBy: control.raidMode.by ? `<@${control.raidMode.by}>` : 'dashboard',
        reason: control.raidMode.reason || 'Enabled from dashboard'
      };
    } else if (!control.raidMode.active && control.raidMode.by && botState.raidMode.active) {
      botState.raidMode = { active: false, since: null, triggeredBy: null, reason: null };
    }
  } catch { /* DB unreachable — in-memory state stands */ }
}

// How many joins within the window count as a raid.
const RAID_JOIN_THRESHOLD = Number(process.env.RAID_JOIN_THRESHOLD) || 8;
const RAID_JOIN_WINDOW_MS = Number(process.env.RAID_JOIN_WINDOW_MS) || 20000; // 20 seconds

// Accounts younger than this are treated as suspicious during an active raid.
const NEW_ACCOUNT_THRESHOLD_MS = Number(process.env.RAID_NEW_ACCOUNT_THRESHOLD_MS) || 7 * 24 * 60 * 60 * 1000; // 7 days

const STAFF_NOTIFY_ROLE_ID = '1459609014865236030';
const RAID_LOG_CHANNEL_ID = process.env.RAID_LOG_CHANNEL_ID || '1482021471197986996';

// Rolling window of recent join timestamps, per guild.
const joinTimestamps = new Map(); // guildId -> number[]

function isNewAccount(user) {
  return Date.now() - user.createdTimestamp < NEW_ACCOUNT_THRESHOLD_MS;
}

async function sendRaidAlert(guild, container) {
  const channel = await guild.channels.fetch(RAID_LOG_CHANNEL_ID).catch(() => null);
  if (!channel) return;
  await channel.send({
    components: [new TextDisplayBuilder().setContent(`<@&${STAFF_NOTIFY_ROLE_ID}>`), container],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { roles: [STAFF_NOTIFY_ROLE_ID] }
  }).catch(err => console.error('Failed to send raid alert:', err));
}

/**
 * Call this from guildMemberAdd for every join. Tracks join rate, and if
 * the threshold is crossed, activates raid mode (triggers lockdown via the
 * callback passed in, to avoid a circular require with commands/lockdown.js).
 */
async function trackJoinAndCheckRaid(member, { onRaidDetected }) {
  const guildId = member.guild.id;
  const now = Date.now();
  await syncDashboardRaid(guildId);

  const recent = (joinTimestamps.get(guildId) || []).filter(t => now - t < RAID_JOIN_WINDOW_MS);
  recent.push(now);
  joinTimestamps.set(guildId, recent);

  if (botState.raidMode.active) return; // already in raid mode, no need to re-trigger

  if (recent.length >= RAID_JOIN_THRESHOLD) {
    joinTimestamps.set(guildId, []); // reset so we don't immediately re-trigger

    botState.raidMode = {
      active: true,
      since: now,
      triggeredBy: 'auto',
      reason: `${recent.length} joins within ${RAID_JOIN_WINDOW_MS / 1000}s`
    };
    await botControl.setRaidModeDb(guildId, true, null, botState.raidMode.reason).catch(() => null);

    let lockdownResult = null;
    try {
      lockdownResult = await onRaidDetected(member.guild);
    } catch (err) {
      console.error('Auto-lockdown on raid detection failed:', err.message);
    }

    const alertContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`# <:hazard:1516053028258451456> Raid Detected`)
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `> **Trigger:** \`${recent.length}\` members joined within \`${RAID_JOIN_WINDOW_MS / 1000}\`s\n` +
          `> **Auto-Lockdown:** ${lockdownResult ? `Locked \`${lockdownResult.modifiedCount}\` channels` : 'Failed to trigger'}\n\n` +
          `Use \`/lockdown action:raid_disable\` (or the dashboard) once the situation is handled to unlock the server and resume normal joins.`
        )
      );

    await sendRaidAlert(member.guild, alertContainer);
  }
}

/**
 * Call this from guildMemberAdd for every join, after trackJoinAndCheckRaid.
 * Only takes action if raid mode is currently active — normal joins outside
 * a raid are never penalized just for having a new account.
 */
async function handleSuspiciousJoin(member, { quarantineMember }) {
  await syncDashboardRaid(member.guild.id);
  if (!botState.raidMode.active) return;

  const suspicious = isNewAccount(member.user) || !member.user.avatar;
  if (!suspicious) return;

  const ageDays = Math.floor((Date.now() - member.user.createdTimestamp) / (24 * 60 * 60 * 1000));
  const reason = `Auto-quarantine: joined during active raid mode with a suspicious account (${ageDays}d old${!member.user.avatar ? ', no avatar' : ''})`;

  await quarantineMember(member, reason).catch(() => null);

  const alertContainer = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <:hazard:1516053028258451456> Suspicious Join During Raid Mode\n` +
        `> **User:** ${member.user.toString()} (\`${member.id}\`)\n` +
        `> **Account Age:** \`${ageDays}\` days\n` +
        `> **Avatar:** ${member.user.avatar ? 'Set' : 'Default (no avatar)'}\n` +
        `> **Action:** Quarantined automatically`
      )
    );

  await sendRaidAlert(member.guild, alertContainer);
}

module.exports = {
  trackJoinAndCheckRaid,
  handleSuspiciousJoin,
  RAID_JOIN_THRESHOLD,
  RAID_JOIN_WINDOW_MS,
  NEW_ACCOUNT_THRESHOLD_MS
};