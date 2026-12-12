const COMMAND_DESCRIPTIONS = {
  about: 'Learn what this bot does and which features it provides.',
  'activity-check': 'Start an attendance check for members of a selected role.',
  'activity-report': 'Summarize recent chat activity for members of a selected role.',
  afk: 'Set your away status and an optional reason shown when you are mentioned.',
  ai: 'Configure the AI assistant for this server.',
  announcement: 'Draft and publish a staff announcement.',
  'backup-load': 'Restore or delete a saved server snapshot. Server owner only.',
  backup: 'Save a manual snapshot of server roles, channels, settings, and member roles.',
  'ban-request': 'Submit a ban request for management review with supporting evidence.',
  ban: 'Ban a member from this server and record the moderation action.',
  botconfig: 'Configure the bot’s server nickname or activity status.',
  clearcase: 'Remove a moderation case from the recorded history.',
  debug: 'Run staff-only diagnostics for the bot’s services.',
  embed: 'Publish a formatted embed from a JSON definition.',
  'erlc-command': 'Send an administrative command to the configured ER:LC server.',
  'erlc-info': 'View the live status of the configured ER:LC server.',
  feedback: 'Submit a rating and feedback for a staff member.',
  giveaway: 'Create giveaways and manage their winner selections.',
  help: 'Browse available bot commands by category.',
  history: 'Review recorded moderation cases for a member.',
  infract: 'Record a staff infraction, including a demotion or termination.',
  infraction: 'View, void, or end an active staff infraction.',
  kick: 'Remove a member from this server and record the moderation action.',
  loa: 'Request or review a staff leave of absence.',
  lockdown: 'Restrict channel access or restore the previous permission state.',
  staffstats: 'View recorded moderation activity for a staff member.',
  nick: 'Change or reset a member’s server nickname.',
  partner: 'Create and manage community partnerships.',
  ping: 'Check bot responsiveness and Discord connection latency.',
  promote: 'Record and announce a staff promotion.',
  promotion: 'View and manage staff promotion records.',
  punishment: 'Create or clear an ER:LC punishment record.',
  purge: 'Delete a selected number of recent messages from this channel.',
  quarantine: 'Apply or remove a member’s quarantine status.',
  'raid-mode': 'Manage raid response mode and its associated server lockdown.',
  ranksync: 'Synchronize ER:LC staff permissions with the configured Discord roles.',
  reload: 'Restart the bot gracefully to load updated files.',
  'reset-modstats': 'Clear stored Discord moderation cases and warning data after confirmation.',
  'roblox-info': 'Look up a Roblox profile and bot-recorded ER:LC punishment history.',
  role: 'Assign or remove a role from a server member.',
  roleall: 'Assign or remove a role for all members in the server.',
  rolemembers: 'List members who currently hold a selected role.',
  say: 'Post a message in this channel as the bot.',
  serverinfo: 'View key information and statistics for this server.',
  'setup-metrics': 'Create the server’s member and activity tracking channels.',
  shift: 'Manage staff shifts, review shift history, and view the leaderboard.',
  shutdown: 'Stop the bot process. Bot owner only.',
  slowmode: 'Set or disable the message slowmode for this channel.',
  'staff-request': 'Notify eligible staff that ER:LC needs on-duty coverage.',
  sticky: 'Create or remove the sticky message for this channel.',
  suggestion: 'Submit a server suggestion or review submitted suggestions.',
  ticket: 'Manage support tickets, access, and ticket settings.',
  'timeout-remove': 'Remove an active timeout from a server member.',
  timeout: 'Apply a preset timeout to a server member.',
  unban: 'Remove a user’s server ban and provide a rejoin invitation.',
  userinfo: 'View profile and membership details for a server member.',
  warn: 'Issue a formal warning and record it in moderation history.'
};

const SUBCOMMAND_DESCRIPTIONS = {
  'ai enable': 'Enable the AI assistant for this server.',
  'ai disable': 'Disable the AI assistant for this server.',
  'backup-load restore': 'Replace server roles and channels from a saved backup after owner confirmation.',
  'backup-load delete': 'Permanently delete one selected saved backup.',
  'infraction view': 'View a staff member’s infraction history or your own record.',
  'infraction case': 'Look up a staff infraction by its case number.',
  'infraction void': 'Void an infraction and restore associated changes where possible.',
  'infraction lift': 'End a suspension or investigation before its scheduled end.',
  'loa request': 'Submit a leave request with its duration and reason.',
  'loa status': 'Check your current or pending leave request.',
  'loa active': 'View staff members with an active or pending leave request.',
  'loa history': 'Review leave request history for yourself or another staff member.',
  'loa manage': 'Open the leave request management panel.',
  'promotion manage': 'View a staff member’s promotion history or void the latest promotion.',
  'punishment create': 'Record and apply an ER:LC warning, kick, ban, or BOLO.',
  'punishment clear': 'Clear an ER:LC punishment by its record ID.',
  'quarantine apply': 'Restrict a member’s access while they are under review.',
  'quarantine remove': 'Restore a member’s access by removing quarantine.',
  'raid-mode enable': 'Enable raid mode and apply the configured lockdown.',
  'raid-mode disable': 'Disable raid mode and restore the previous channel permissions.',
  'raid-mode status': 'View the current raid mode status.',
  'role add': 'Assign a role to a server member.',
  'role remove': 'Remove a role from a server member.',
  'shift panel': 'Open the shift panel to start, pause, or end a shift.',
  'shift leaderboard': 'View staff shift totals for the current week.',
  'shift history': 'Review shift sessions for yourself or another staff member.',
  'shift manage': 'Open staff shift administration tools.',
  'suggestion submit': 'Submit a suggestion for staff review.',
  'suggestion manage': 'Review, approve, deny, or remove submitted suggestions.',
  'ticket panel': 'Post or refresh the support ticket panel.',
  'ticket close': 'Close the current ticket and record a reason if provided.',
  'ticket closerequest': 'Schedule the current ticket to close after a delay.',
  'ticket add': 'Grant a member access to the current ticket.',
  'ticket remove': 'Remove a member’s access to the current ticket.',
  'ticket escalate': 'Move the current ticket to another support category.',
  'ticket wipe': 'Permanently remove ticket records from the database.',
  'ticket blacklist add': 'Prevent a member from opening new tickets.',
  'ticket blacklist remove': 'Restore a member’s ability to open tickets.',
  'ticket blacklist list': 'View members currently blocked from opening tickets.'
};

// Discord requires required options to precede optional ones. These helpers
// also apply consistent, reviewed descriptions to the registered commands.
function normalizeSlashCommand(command) {
  const clone = structuredClone(command);
  if (COMMAND_DESCRIPTIONS[clone.name]) clone.description = COMMAND_DESCRIPTIONS[clone.name];
  function normalize(options, parentPath) {
    if (!Array.isArray(options)) return;
    for (const option of options) {
      const route = `${parentPath} ${option.name}`;
      if (option.type === 1 || option.type === 2) {
        if (SUBCOMMAND_DESCRIPTIONS[route]) option.description = SUBCOMMAND_DESCRIPTIONS[route];
      }
      normalize(option.options, route);
    }
    options.sort((a, b) => Number(!!b.required) - Number(!!a.required));
  }
  normalize(clone.options, clone.name);
  return clone;
}

module.exports = { normalizeSlashCommand };
