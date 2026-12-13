# Project structure

```
index.js                 Entry point only - loads .env, wires everything together, logs in
core/
  shared.js              Discord client, database models, helpers used by many files
  timers.js              Repeating background jobs (giveaways, backups, quota summaries, tickets...)
  presence.js            Rotating bot status text
  ready.js               Runs once when the bot comes online (registers slash commands, etc.)
  messageCreate.js       Message handling (AFK, sticky messages, ER:LC webhook, prefix commands)
  interactions/
    index.js             Receives every interaction and hands it to the right handler list
    dispatch.js          Tiny helper that runs a handler list in order
    buttons/             One file per feature (tickets, shifts, loa, automod, giveaways...)
    selectMenus/         Same, for dropdown menus
    modals/              Same, for pop-up forms
  memberJoinLeave.js     Auto-role on join, anti-raid, partnership cleanup on leave
  antiNuke.js            Anti-nuke watchdogs (dangerous roles/perms, mass channel delete)
  serverLogs.js          Server logging (message edits/deletes, roles, channels, invites...)
  rankSyncAndLoa.js      ER:LC rank sync + leave-of-absence expiry
  infractionSweep.js     Ends staff suspensions when their time is up
commands/                One file per slash command
utils/                   Reusable logic (ER:LC API, ranks, promotions, tickets, automod...)
models/                  Database models
modules/, modules-packages/   Pluggable add-on modules (session management)
docs/                    Notes and plans
```

**Adding a new button/modal/dropdown handler:** add an entry to the matching
file in `core/interactions/<type>/` (or create a new file there and list it in
`core/interactions/index.js`). Each entry is `{ match, handle }`; `handle`
either returns (stop) or finishes without returning (keep checking others).

**Adding a new slash command:** drop a file in `commands/` - it is picked up
automatically (run `npm run deploy` to register it with Discord).
