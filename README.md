# AKSRP Management

Discord bot for the AKSRP ER:LC roleplay community - staff management, infractions, tickets, appeals, LOA, marketplace, sessions/quota, giveaways, CAD data, and more.

This repository holds the complete bot source: the original snapshot plus all updates made for exact parity with the AKSRP web dashboard (shared MongoDB collections, matching Discord Components V2 cards, watchdog/BOLO, ER:LC integration, CAD/elibrary data).

## Structure

- `index.js` - bot entrypoint
- `core/` - interaction handlers (buttons, menus, modals)
- `commands/` - slash commands
- `models/` - Mongoose models
- `utils/` - shared helpers (permissions, ranks, ER:LC relay/watchdog, ...)
- `modules/`, `modules-packages/` - feature modules

## Setup

1. `npm install`
2. Fill in your bot config (token, guild/channel IDs, MongoDB URI) - see `commands/botconfig.js` and keep secrets out of git (`.env` is gitignored).
3. `node index.js`

> This is a private repository - it contains server configuration. Do not make it public without auditing config values first.
