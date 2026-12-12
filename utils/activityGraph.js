const { ContainerBuilder, TextDisplayBuilder, MediaGalleryBuilder, MediaGalleryItemBuilder, MessageFlags } = require('discord.js');
const DailyStats = require('../models/DailyStats');

const STAFF_CHANNEL_ID = '1482021471197986996'; // Change this to your preferred auto-post channel

async function generateAndPostGraph(client, channelId = STAFF_CHANNEL_ID) {
  const guild = client.guilds.cache.first();
  if (!guild) return;

  // Get the last 7 days including today
  const labels = [];
  const dates = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    labels.push(d.toLocaleDateString('en-US', { weekday: 'short' }));
    dates.push(d.toISOString().slice(0, 10));
  }

  const stats = await DailyStats.find({ guildId: guild.id, dateString: { $in: dates } });
  
  const msgData = [];
  const joinData = [];
  const vcData = [];

  let totalMsgs = 0, totalJoins = 0, totalVc = 0;

  dates.forEach(dateStr => {
    const day = stats.find(s => s.dateString === dateStr);
    const msgs = day ? day.messages : 0;
    const joins = day ? day.joins : 0;
    const vc = day ? day.vcMinutes : 0;
    
    msgData.push(msgs);
    joinData.push(joins);
    vcData.push(vc);

    totalMsgs += msgs;
    totalJoins += joins;
    totalVc += vc;
  });

  // Build QuickChart Config
  const chartConfig = {
    type: 'line',
    data: {
      labels: labels,
      datasets: [
        { label: 'Messages', data: msgData, borderColor: '#5865F2', backgroundColor: '#5865F2', fill: false, tension: 0.3 },
        { label: 'New Joins', data: joinData, borderColor: '#57F287', backgroundColor: '#57F287', fill: false, tension: 0.3 },
        { label: 'VC Minutes', data: vcData, borderColor: '#EB459E', backgroundColor: '#EB459E', fill: false, tension: 0.3 }
      ]
    },
    options: {
      title: { display: true, text: `${guild.name} - Last 7 Days Activity`, fontColor: '#ffffff' },
      legend: { labels: { fontColor: '#ffffff' } },
      scales: {
        xAxes: [{ gridLines: { color: 'rgba(255,255,255,0.1)' }, ticks: { fontColor: '#b9bbbe' } }],
        yAxes: [{ gridLines: { color: 'rgba(255,255,255,0.1)' }, ticks: { fontColor: '#b9bbbe', beginAtZero: true } }]
      }
    }
  };

  const chartUrl = `https://quickchart.io/chart?c=${encodeURIComponent(JSON.stringify(chartConfig))}&w=800&h=400&bkg=%232f3136`;

  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel) return console.error('[Activity Graph] Channel not found.');

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(`## <:directive:1516048006699548794> Weekly Server Activity\nHere is the live activity data for the last 7 days.`)
    )
    .addMediaGalleryComponents(
      new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL(chartUrl))
    )
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### 7-Day Totals:\n` +
        `> <:cmgt:1516048706707914903> **Messages:** \`${totalMsgs.toLocaleString()}\`\n` +
        `> <:members:1509563971190001764> **New Joins:** \`${totalJoins.toLocaleString()}\`\n` +
        `> <:clock_var_2:1515840425628270653> **Voice Minutes:** \`${totalVc.toLocaleString()}\``
      )
    );

  await channel.send({ components: [container], flags: MessageFlags.IsComponentsV2 });
}

function startWeeklyGraph(client) {
  // Check every hour if it's Sunday at 8:00 PM (20:00)
  setInterval(() => {
    const now = new Date();
    if (now.getDay() === 0 && now.getHours() === 20 && now.getMinutes() === 0) {
      generateAndPostGraph(client).catch(() => null);
    }
  }, 60 * 60 * 1000);
}

module.exports = { generateAndPostGraph, startWeeklyGraph };