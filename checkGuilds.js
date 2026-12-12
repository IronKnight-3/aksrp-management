require('dotenv').config();
const { Client, GatewayIntentBits } = require('discord.js');
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once('ready', () => {
  console.log('ready', client.guilds.cache.map(g => `${g.id} ${g.name}`).join(' | '));
  process.exit(0);
});

client.login(process.env.TOKEN).catch(err => {
  console.error('login error', err);
  process.exit(1);
});
