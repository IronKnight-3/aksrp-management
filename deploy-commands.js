const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const { REST, Routes } = require('discord.js');
const fs = require('fs');
const { normalizeSlashCommand } = require('./utils/slashCommandOptions');

const commands = [];
const commandsPath = path.join(__dirname, 'commands');
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

console.log('Scanning commands directory...');

for (const file of commandFiles) {
  const filePath = path.join(commandsPath, file);
  const command = require(filePath);

  // Strict Check: Must have data.name AND must be a real SlashCommandBuilder (has toJSON)
  if (!command?.data?.name || typeof command.data.toJSON !== 'function') {
    console.warn(`Skipping ${file} - not a valid slash command`);
    continue;
  }

  commands.push(normalizeSlashCommand(command.data.toJSON()));
  console.log(`Loaded for registration: /${command.data.name}`);
}

try {
  const sessionManagement = require('./modules-packages/sessionManagement');
  const enabled = sessionManagement.enabled?.({
    logger: {
      warn: message => console.warn(message),
      info: () => {},
      error: () => {},
    },
  }) ?? true;

  if (enabled) {
    for (const slashCommand of sessionManagement.slashCommands ?? []) {
      if (!slashCommand?.definition?.name) continue;
      commands.push(normalizeSlashCommand(slashCommand.definition));
      console.log(`Loaded integrated module command: /${slashCommand.definition.name}`);
    }
  }
} catch (err) {
  console.warn(`Skipping integrated module commands: ${err.message}`);
}

const token = process.env.DISCORD_TOKEN || process.env.TOKEN;
const clientId = process.env.CLIENT_ID || process.env.APP_ID;

if (!token || !clientId) {
  console.error('Missing configuration: ensure TOKEN/DISCORD_TOKEN and CLIENT_ID/APP_ID are set in .env.');
  process.exit(1);
}

const rest = new REST({ version: '10' }).setToken(token);

(async () => {
  try {
    console.log(`Registering ${commands.length} slash command(s)...`);
    await rest.put(
      Routes.applicationCommands(clientId),
      { body: commands },
    );
    console.log('Slash commands registered globally.');
  } catch (error) {
    console.error('Failed to register commands:', error);
    process.exit(1);
  }
})();