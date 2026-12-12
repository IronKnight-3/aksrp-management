const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { REST, Routes } = require('discord.js');

// One-time cleanup: wipes out any guild-scoped commands currently
// registered for GUILD_ID. Global commands (which index.js registers
// automatically on every boot) are left untouched.
//
// Why this is needed: deploy-commands.js and loadcmd.js used to silently
// register commands to this guild whenever GUILD_ID was set in .env,
// creating a second, guild-scoped copy of every command alongside the
// global set — which is why every command was showing up twice in the
// picker. Both scripts have been fixed to only ever register globally
// from now on, but Discord doesn't automatically clear out commands that
// were already registered to a guild — this has to be done explicitly,
// once, to remove what's already live.
//
// Safe to run more than once — PUTting an empty array is idempotent.

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
const clientId = process.env.CLIENT_ID || process.env.APP_ID;
const guildId = process.env.GUILD_ID;

if (!token || !clientId) {
  console.error('Missing configuration: ensure TOKEN/DISCORD_TOKEN and CLIENT_ID/APP_ID are set in .env.');
  process.exit(1);
}

if (!guildId) {
  console.log('No GUILD_ID set in .env — nothing to clean up.');
  process.exit(0);
}

const rest = new REST({ version: '10' }).setToken(token);

(async () => {
  try {
    console.log(`Clearing guild-scoped commands for guild ${guildId}...`);
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body: [] });
    console.log('Done. Guild-scoped commands cleared — only the global set (from index.js / deploy-commands.js) remains.');
    console.log('Discord may take a few minutes to update the command picker in every server/client.');
  } catch (error) {
    console.error('Failed to clear guild commands:', error);
    process.exit(1);
  }
})();
