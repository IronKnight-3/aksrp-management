const mongoose = require('mongoose');

// One document per guild. This is the backbone of making the bot
// multi-server: every role ID and channel ID that used to be hardcoded
// gets read from here instead, resolved fresh (through the small cache in
// utils/guildConfig.js) on every permission check and every log send.
//
// Role tiers (all arrays - holding ANY role in the array is sufficient,
// matching the existing denyMissingRole "ANY of these" pattern):
//   moderationRoles - warn, timeout, timeout-remove, clearcase (lighter
//     moderation actions)
//   highModRoles     - kick, ban, unban, ban-request approve/deny,
//     automod case approve/change/dismiss (heavier, more permanent actions)
//   erlcStaffRoles    - ER:LC in-game staff commands (erlc-command,
//     rank sync eligibility)
//
// Channels - named log/functional channel IDs. Kept as a flexible
// sub-schema (fixed known keys) rather than a Map so validation and
// autocomplete in /config stay simple.
const guildConfigSchema = new mongoose.Schema({
  guildId: { type: String, required: true, unique: true },

  roles: {
    moderationRoles: { type: [String], default: [] },
    highModRoles:    { type: [String], default: [] },
    erlcStaffRoles:  { type: [String], default: [] },       // ER:LC: kick, ban, log, pm, tp
    erlcSeniorStaffRoles: { type: [String], default: [] }   // ER:LC: :m, :h, mod, unmod, admin, unadmin, shutdown
  },

  // Per-guild configurable be it a single value - these used to be
  // hardcoded or read from environment variables, but a single-process
  // multi-server bot can't use env vars for these (an env var is one
  // value for the whole process, not per guild). Now genuinely per-guild.
  settings: {
    quarantineRoleId: { type: String, default: null }, // automod: added on top of the holding timeout for hate-speech/NSFW cases; also used by anti-nuke's own quarantine (utils/quarantine.js) and the channel lockdown enforcer (utils/quarantineEnforcer.js) - same role, one config value
    quarantineBypassRoleId: { type: String, default: null }, // anti-nuke: role that's immune to quarantine (e.g. a trusted bot's own role)
    banAppealUrl:      { type: String, default: null }, // shown in ban DMs
    serverInviteLink:  { type: String, default: null }, // shown in unban DMs
    erlcApiKey:        { type: String, default: null }, // this guild's ER:LC private-server API key (each server has its own)
    dockApiKey:        { type: String, default: null }, // this guild's Dock verification API key
    dockPid:           { type: String, default: null }, // this guild's Dock PID
    verifyHoldAlt:     { type: Boolean, default: false }, // alt detection: hold verification when the Roblox account links to a blacklisted/banned Discord
    trainingMinPlayers: { type: Number, default: null }, // min ER:LC players to publish a training announcement (Administration → Training Requirements; null = 30)
    trainingQuizPassScore: { type: Number, default: null }, // correct answers needed to pass the training quiz (null = all questions). Passing awards NO role - the quiz is only one part of a training.
    trainingRecertDays: { type: Number, default: null }, // days since last passed training before recertification is due (Administration → Training Requirements; null = 90)
    // Watchdog tuning (Administration → Watchdog). Loose object; null =
    // bot defaults. Keys: pollSeconds, heuristicMinKills, massMinKills,
    // heuristicWindowMinutes, aiKills, avatarScan, avatarVision, nameScan.
    watchdog: { type: mongoose.Schema.Types.Mixed, default: null }
  },
  // Per-guild overrides for editable message/embed text (see
  // utils/templates.js for the field definitions per template key, e.g.
  // "ticketPanel"). Stored as a loose Map rather than a fixed sub-schema
  // since different template keys have different field sets, and new
  // template keys can be added in utils/templates.js without a schema
  // migration here. Missing keys/fields fall back to the hardcoded
  // defaults defined alongside each template - a guild only needs an
  // entry here for fields it's actually customized.
  templates: { type: Map, of: mongoose.Schema.Types.Mixed, default: {} },

  channels: {
    modLog:            { type: String, default: null }, // warn/kick/ban/unban/timeout case logs
    automodLog:         { type: String, default: null }, // automod flag alerts + approval log
    raidLog:            { type: String, default: null }, // anti-raid watchdog alerts
    verificationLog:    { type: String, default: null },
    messageLog:          { type: String, default: null }, // edits/deletes/bulk deletes
    guildUpdateLog:      { type: String, default: null },
    memberUpdateLog:     { type: String, default: null }, // nickname changes, joins, leaves
    inviteLog:           { type: String, default: null },
    channelLog:          { type: String, default: null }, // channel create/update/delete
    roleLog:             { type: String, default: null }, // role create/update/delete, member role add/remove
    banRequestChannel:   { type: String, default: null },  // where /ban-request submissions get posted for review
    watchdogChannelId:   { type: String, default: null }  // watchdog alerts channel (Administration → Discord; null = env/default/name fallback)
  },

  updatedAt: { type: Date, default: Date.now },
  updatedBy: { type: String } // Discord user ID of whoever last ran /config
});

guildConfigSchema.pre('save', function (next) {
  this.updatedAt = new Date();
  next();
});

module.exports = mongoose.model('GuildConfig', guildConfigSchema);
