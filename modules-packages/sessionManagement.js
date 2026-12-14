const crypto = require('node:crypto');
const promises = require('node:fs/promises');
const path = require('node:path');
const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SectionBuilder,
  SeparatorBuilder,
  SlashCommandBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const mongoose = require('mongoose');
const SessionVote = require('../models/SessionVote');
const { buildJoinUrl } = require('../utils/erlc');
const shifts = require('../utils/shifts'); // <-- ADDED
const { resolveBannerUrl } = require('../utils/bannerUrls');

const env = {
  erlcServerKey: String(process.env.ERLC_API_KEY || '').trim(),
};

function splitIds(value) {
  return String(value || '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);
}

const TOGGLE_ROLE_BUTTON_ID = 'session:notify-role';
const VOTE_BUTTON_PREFIX = 'session:vote:';
const VIEW_VOTERS_BUTTON_PREFIX = 'session:view-voters:';

const config = {
  enabled: true, 
  guildId: process.env.SESSION_GUILD_ID || process.env.GUILD_ID || '', 
  allowedRoleIds: splitIds(process.env.SESSION_ALLOWED_ROLE_IDS), 
  allowAdministrators: true, 
  // Env wins; fallback is the sessions channel the panel text links to.
  sessionsChannelId: process.env.SESSION_CHANNEL_ID || '1532697235286917140',
  notificationRoleId: process.env.SESSION_NOTIFICATION_ROLE_ID || '', 
  staffRoleId: process.env.SESSION_STAFF_ROLE_ID || '', 
  weekdayTimestamp: '1782406800', 
  weekendTimestamp: '1782396000', 
  updateIntervalMs: 60_000, 
  storageMode: process.env.SESSION_STORAGE_MODE || 'mongo', 
  jsonFilePath: 'session-management.json', 
  mongoCollectionName: 'session_management', 
  voteCooldownMs: 5_000, 
  panelTopBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575039992496208/Arkansas-sessions.png?ex=6b0d6b6c&is=6b0c19ec&hm=9fd881a71cf97f8759e40f837d3235f72f6edd359520bad37e01585848de184c&', 
  panelBottomBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c', 
  startupTopBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575037979369614/Arkansas-startup.png?ex=6b0d6b6c&is=6b0c19ec&hm=b6db799f635803f5cacdd4087ee9c0ddadcc756d6a1df5173625bf138ff8f1f0&', 
  startupBottomBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c', 
  fullTopBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575037631107203/Arkansas-full.png?ex=6b0d6b6c&is=6b0c19ec&hm=3ee2685bb5472e1374180da947d147e76112db231365b600604d217750761890&', 
  fullBottomBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c', 
  boostTopBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575037274587236/Arkansas-boost.png?ex=6b0d6b6c&is=6b0c19ec&hm=7122b6878f7c3ea0be39dc6bd8d35b2b9545226ae678a75fdc3fc0ef169ed833&', 
  boostBottomBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c', 
  shutdownTopBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576575036905627779/Arkansas-shutdown.png?ex=6b0d6b6c&is=6b0c19ec&hm=8270478aaf91ae5306ef5ad5de18e7a02d17c7f4caaceecdd22ca557161874a2&', 
  shutdownBottomBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c', 
  voteTopBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1582112926150688990/Arkansas_Banner2.png?ex=6b2190fb&is=6b203f7b&hm=10dbdffff9f6ce618a53a2b6718d8e434a1919494ba8e1f6c0c0c29ae4064b58', 
  voteBottomBannerUrl: 'https://cdn.discordapp.com/attachments/1459609025254527205/1576582919118655709/Arkansas-footer.png?ex=6b0d72c3&is=6b0c2143&hm=cb41bdd6a8bfbe281e2c4567ea2fc7b3f039b3630223dda25c86ba5814c9545c', 
  serverName: 'Arkansas State Roleplay', 
  serverOwner: 'Mxvrstan1', 
  joinCode: 'WxBCy', 
  panelTitle: '### Live Server Status', 
  panelBodyText:
    'Welcome to **Arkansas State Roleplay** sessions.\nSessions are managed by our Management Board, and typically take place every day.\nFeel free to join <#1532697235286917140> when awaiting an SSU!', 
  playersLabel: '**Players**\n-# How many players are in-game', 
  queueLabel: '**Queue**\n-# How many players are waiting to join', 
  staffLabel: '**Staff**\n-# How many staff are in-game moderating', 
  onlineLabel: 'Online', 
  offlineLabel: 'Offline', 
  joinButtonLabel: 'Quick Join', 
  notificationButtonLabel: 'Session Notification', 
  notificationButtonEmoji: { id: '', name: '' }, 
  startupTitle: '## Session Startup', 
  startupBodyTemplate:
    '<@&[notification_role_id]> @here\n-# [voters]\n\n' +
    '> A server start-up has been initiated! Please ensure you have read and understood our regulations prior to joining.\n\n' +
    '**Game Information**\n' +
    '> **Server Name**: [server_name]\n' +
    '> **Server Owner**: [server_owner]\n' +
    '> **Join Code**: [join_code]', 
  fullTitle: '## Session Full', 
  fullBodyText:
    '> The session has been full since **[relative_timestamp]**. Keep trying to join us for some amazing roleplays!', 
  boostTitle: '## Session Boost', 
  boostBodyTemplate:
    '<@&[notification_role_id]> @here\n\n' +
    '> The in-game server count is currently **low**. Join up to skip the queue and participate in some amazing roleplays!', 
  shutdownTitle: '## Session Shutdown', 
  shutdownBodyText:
    '> The in-game server is currently on shutdown. Please refrain from attempting to join during this time. Be sure to obtain the session ping role to be notified for the next session!', 
  voteTitle: '## Session Vote', 
  voteBodyTemplate:
    '<@&[notification_role_id]> @here\n\n' +
    '> Please cast your vote below for the upcoming session. We require **[required_votes] votes** to start a session and if you vote, you are committing to join. Failure to participate after voting will result in moderation.', 
  voteButtonLabelTemplate: '[count]/[required_votes]', 
  voteButtonEmoji: { id: '1515840437091303557', name: 'plane' }, 
  viewVotersButtonLabel: 'View Voters', 
  viewVotersButtonEmoji: { id: '1509563971190001764', name: 'members' }, 
  voterDmText:
    'Hey [user_mention], thank you for voting for the session. The session has now started; please join the game to avoid getting moderated!', 
};

const slash = {
  guildId: config.guildId.trim(),
  definition: new SlashCommandBuilder()
    .setName('session')
    .setDescription('Session management commands.')
    .addSubcommand((subcommand) =>
      subcommand.setName('panel').setDescription('Create or replace the live session panel.'),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName('startup').setDescription('Post a session startup announcement.'),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName('full').setDescription('Post a session full announcement.'),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName('boost').setDescription('Post a low-player session boost announcement.'),
    )
    .addSubcommand((subcommand) =>
      subcommand.setName('shutdown').setDescription('Post a session shutdown announcement.'),
    )
    .addSubcommand((subcommand) =>
      subcommand
        .setName('vote')
        .setDescription('Post a new session vote.')
        .addIntegerOption((option) =>
          option
            .setName('required_voters')
            .setDescription('Number of votes needed before the session starts')
            .setRequired(true)
            .setMinValue(1),
        ),
    )
    .setDefaultMemberPermissions(null)
    .toJSON(),
};

function normalizeIds(ids) {
  return [...new Set((ids || []).map((id) => String(id || '').trim()).filter(Boolean))];
}

function hasAccess(member) {
  if (!member) return false;
  if (config.allowAdministrators && member.permissions.has(PermissionFlagsBits.Administrator)) {
    return true;
  }
  const roleIds = normalizeIds(config.allowedRoleIds);
  if (!roleIds.length) return true;
  return roleIds.some((roleId) => member.roles.cache.has(roleId));
}

function renderTemplate(template, values) {
  let output = String(template || '');
  for (const [key, value] of Object.entries(values || {})) {
    output = output.replaceAll(`[${key}]`, String(value));
  }
  return output;
}

function getEmojiObject(input) {
  if (!input?.id && !input?.name) return null;
  return {
    ...(input.id ? { id: String(input.id) } : {}),
    ...(input.name ? { name: String(input.name) } : {}),
    ...(input.animated ? { animated: true } : {}),
  };
}

function buildBannerMedia(url) {
  const normalized = String(url || '').trim();
  if (!normalized) return [];
  return [
    new MediaGalleryBuilder().addItems(
      new MediaGalleryItemBuilder().setURL(normalized),
    ),
  ];
}

function addOptionalTextDisplay(container, content) {
  const text = String(content || '').trim();
  if (!text) return;
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
}

function formatRelativeNow() {
  return `<t:${Math.floor(Date.now() / 1000)}:R>`;
}

function panelDocId(guildId) {
  return `panel:${guildId}`;
}

function buildVoteDocId(guildId, sessionId) {
  return `vote:${guildId}:${sessionId}`;
}

function createJsonStore() {
  const filePath = path.resolve(process.cwd(), config.jsonFilePath);
  let lock = Promise.resolve();

  const withLock = async (fn) => {
    const next = lock.then(fn, fn);
    lock = next.then(
      () => undefined,
      () => undefined,
    );
    return await next;
  };

  const readAll = async () => {
    const raw = await promises.readFile(filePath, 'utf8').catch(() => null);
    if (!raw) return { panels: {}, votes: {} };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { panels: {}, votes: {} };
    return {
      panels: parsed.panels ?? {},
      votes: parsed.votes ?? {},
    };
  };

  const writeAll = async (data) => {
    await promises.writeFile(filePath, JSON.stringify(data, null, 2), 'utf8');
  };

  return {
    init: async () => {
      await withLock(async () => {
        const existing = await promises.stat(filePath).catch(() => null);
        if (!existing) await writeAll({ panels: {}, votes: {} });
      });
    },
    getPanel: async (guildId) =>
      await withLock(async () => {
        const all = await readAll();
        return all.panels[panelDocId(guildId)] ?? null;
      }),
    savePanel: async (guildId, channelId, messageId, extra = {}) => {
      await withLock(async () => {
        const all = await readAll();
        const id = panelDocId(guildId);
        
        const now = Date.now();
        const existing = all.panels[id] ?? null;
        all.panels[id] = {
          _id: id,
          type: 'panel',
          guildId,
          channelId,
          messageId,
          statusOverride:
            extra.statusOverride !== undefined ? extra.statusOverride : (existing?.statusOverride ?? null),
          createdAt: existing?.createdAt || now,
          updatedAt: now,
        };
        await writeAll(all);
      });
    },
    getVote: async (guildId, sessionId) =>
      await withLock(async () => {
        const all = await readAll();
        return all.votes[buildVoteDocId(guildId, sessionId)] ?? null;
      }),
    getActiveVote: async (guildId) =>
      await withLock(async () => {
        const all = await readAll();
        return Object.values(all.votes)
          .filter((vote) => vote.guildId === guildId && vote.active)
          .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
      }),
    getLatestVote: async (guildId) =>
      await withLock(async () => {
        const all = await readAll();
        return Object.values(all.votes)
          .filter((vote) => vote.guildId === guildId)
          .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
      }),
    createVote: async (doc) => {
      await withLock(async () => {
        const all = await readAll();
        all.votes[doc._id] = doc;
        await writeAll(all);
      });
      return doc;
    },
    updateVote: async (guildId, sessionId, update) => {
      await withLock(async () => {
        const all = await readAll();
        const id = buildVoteDocId(guildId, sessionId);
        const existing = all.votes[id];
        if (!existing) return;
        all.votes[id] = {
          ...existing,
          ...update,
          updatedAt: Date.now(),
        };
        await writeAll(all);
      });
    },
    deleteVote: async (guildId, sessionId) => {
      await withLock(async () => {
        const all = await readAll();
        delete all.votes[buildVoteDocId(guildId, sessionId)];
        await writeAll(all);
      });
    },
  };
}

function createMongoStore() {
  let collectionPromise = null;

  const getCollection = async () => {
    if (collectionPromise) return collectionPromise;
    collectionPromise = (async () => {
      if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
        throw new Error('Mongoose is not connected.');
      }
      const db = mongoose.connection.db;
      const collection = db.collection(config.mongoCollectionName);
      await collection.createIndex({ _id: 1 }, { unique: true }).catch(() => null);
      await collection.createIndex({ type: 1, guildId: 1, active: 1 }).catch(() => null);
      await collection.createIndex({ type: 1, guildId: 1, createdAt: -1 }).catch(() => null);
      return collection;
    })();
    return collectionPromise;
  };

  return {
    init: async () => {
      await getCollection();
    },
    getPanel: async (guildId) => {
      const collection = await getCollection();
      return await collection.findOne({ _id: panelDocId(guildId), type: 'panel' });
    },
    savePanel: async (guildId, channelId, messageId, extra = {}) => {
      const collection = await getCollection();
      const now = Date.now();
      await collection.updateOne(
        { _id: panelDocId(guildId) },
        {
          $set: {
            type: 'panel',
            guildId,
            channelId,
            messageId,
            ...(extra.statusOverride !== undefined ? { statusOverride: extra.statusOverride } : {}),
            updatedAt: now,
          },
          $setOnInsert: { createdAt: now },
        },
        { upsert: true },
      );
    },
    getVote: async (guildId, sessionId) => {
      const collection = await getCollection();
      return await collection.findOne({ _id: buildVoteDocId(guildId, sessionId), type: 'vote' });
    },
    getActiveVote: async (guildId) => {
      const collection = await getCollection();
      return await collection.findOne({ type: 'vote', guildId, active: true }, { sort: { createdAt: -1 } });
    },
    getLatestVote: async (guildId) => {
      const collection = await getCollection();
      return await collection.findOne({ type: 'vote', guildId }, { sort: { createdAt: -1 } });
    },
    createVote: async (doc) => {
      const collection = await getCollection();
      await collection.insertOne({ ...doc, type: 'vote' });
      return { ...doc, type: 'vote' };
    },
    updateVote: async (guildId, sessionId, update) => {
      const collection = await getCollection();
      await collection
        .updateOne(
          { _id: buildVoteDocId(guildId, sessionId), type: 'vote' },
          { $set: { ...update, updatedAt: Date.now() } },
        )
        .catch(() => null);
    },
    deleteVote: async (guildId, sessionId) => {
      const collection = await getCollection();
      await collection.deleteOne({ _id: buildVoteDocId(guildId, sessionId), type: 'vote' }).catch(() => null);
    },
  };
}

function createStore() {
  if (config.storageMode === 'mongo') return createMongoStore();
  return createJsonStore();
}

let store = null;

// The bot's ER:LC key normally lives in the per-guild DB config
// (/config settings-set key:"ER:LC API Key"; guildConfig defaults it
// from ERLC_API_KEY env). Resolve env first, then the DB config, so
// the session module works however the key was provided.
async function resolveErlcKey(guildId) {
  if (env.erlcServerKey) return env.erlcServerKey;
  try {
    const { getGuildConfig } = require('../utils/guildConfig');
    const cfg = await getGuildConfig(guildId || config.guildId);
    const key = cfg?.settings?.erlcApiKey;
    if (key) return String(key).trim();
  } catch {}
  return '';
}

async function fetchErlcServerData(guildId) {
  const key = await resolveErlcKey(guildId);
  if (!key) throw new Error('No ER:LC API key configured - set ERLC_API_KEY in the bot env or run /config settings-set key:"ER:LC API Key".');
  const res = await fetch('https://api.erlc.gg/v2/server?Players=true&Staff=true&Queue=true', {
    method: 'GET',
    headers: {
      'server-key': key,
      'Content-Type': 'application/json',
    },
  }).catch(() => null);

  if (!res || !res.ok) {
    throw new Error(`Failed to fetch ER:LC server data (${res?.status || 0}).`);
  }
  return (await res.json().catch(() => null)) || {};
}

function buildQuickJoinButton(joinCode = config.joinCode) {
  return new ButtonBuilder()
    .setLabel(config.joinButtonLabel)
    .setStyle(ButtonStyle.Link)
    .setURL(buildJoinUrl());
}

function buildNotificationRoleButton() {
  const roleId = String(config.notificationRoleId || '').trim();
  if (!roleId) return null;

  const button = new ButtonBuilder()
    .setCustomId(TOGGLE_ROLE_BUTTON_ID)
    .setLabel(config.notificationButtonLabel)
    .setStyle(ButtonStyle.Secondary);

  const emoji = getEmojiObject(config.notificationButtonEmoji);
  if (emoji) button.setEmoji(emoji);
  return button;
}

function buildVoteActionRow(sessionId, count, requiredVotes) {
  const voteButton = new ButtonBuilder()
    .setCustomId(`${VOTE_BUTTON_PREFIX}${sessionId}`)
    .setLabel(
      renderTemplate(config.voteButtonLabelTemplate, {
        count,
        required_votes: requiredVotes,
      }),
    )
    .setStyle(ButtonStyle.Secondary);

  const voteEmoji = getEmojiObject(config.voteButtonEmoji);
  if (voteEmoji) voteButton.setEmoji(voteEmoji);

  const viewButton = new ButtonBuilder()
    .setCustomId(`${VIEW_VOTERS_BUTTON_PREFIX}${sessionId}`)
    .setLabel(config.viewVotersButtonLabel)
    .setStyle(ButtonStyle.Secondary);

  const viewEmoji = getEmojiObject(config.viewVotersButtonEmoji);
  if (viewEmoji) viewButton.setEmoji(viewEmoji);

  return new ActionRowBuilder().addComponents(voteButton, viewButton);
}

function buildPanelContainer(params) {
  const players = Array.isArray(params.data?.Players) ?
    params.data.Players.length : params.data?.CurrentPlayers ?? 0;
  const queue = Array.isArray(params.data?.Queue) ? params.data.Queue.length : 0;
  const maxPlayers = Number(params.data?.MaxPlayers || 40);
  const joinKey = String(params.data?.JoinKey || config.joinCode || '').trim();
  const staffCount = params.staffCount;
  const isOnline = params.statusOverride === 'online'
    ? true
    : params.statusOverride === 'offline'
      ? false
      : players >= 1;

  const container = new ContainerBuilder();
  const topBanners = buildBannerMedia(config.panelTopBannerUrl);

  for (const media of topBanners) {
    container.addMediaGalleryComponents(media);
  }
  if (topBanners.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  }
  
  addOptionalTextDisplay(container, config.panelTitle);
  addOptionalTextDisplay(
    container,
    renderTemplate(config.panelBodyText, {
      weekday_timestamp: config.weekdayTimestamp,
      weekend_timestamp: config.weekendTimestamp,
    }),
  );

  container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(config.playersLabel))
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId('session:players')
            .setLabel(`${players}/${maxPlayers}`)
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        ),
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(config.queueLabel))
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId('session:queue')
            .setLabel(String(queue))
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        ),
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addSectionComponents(
      new SectionBuilder()
        .addTextDisplayComponents(new TextDisplayBuilder().setContent(config.staffLabel))
        .setButtonAccessory(
          new ButtonBuilder()
            .setCustomId('session:staff')
            .setLabel(String(staffCount))
            .setStyle(ButtonStyle.Secondary)
            .setDisabled(true),
        ),
    )
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true));

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('session:status')
      .setLabel(isOnline ? config.onlineLabel : config.offlineLabel)
      .setStyle(isOnline ? ButtonStyle.Success : ButtonStyle.Danger)
      .setDisabled(true),
    new ButtonBuilder()
      .setLabel(config.joinButtonLabel)
      .setStyle(ButtonStyle.Link)
      .setURL(buildJoinUrl()),
  );

  const roleButton = buildNotificationRoleButton();
  if (roleButton) row.addComponents(roleButton);
  container.addActionRowComponents(row);

  const bottomBanners = buildBannerMedia(config.panelBottomBannerUrl);
  if (bottomBanners.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  }
  for (const media of bottomBanners) {
    container.addMediaGalleryComponents(media);
  }
  return container;
}

function buildAnnouncementContainer(params) {
  const container = new ContainerBuilder();
  const topBanners = buildBannerMedia(params.topBannerUrl);

  for (const media of topBanners) {
    container.addMediaGalleryComponents(media);
  }
  if (topBanners.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  }
  
  addOptionalTextDisplay(container, params.title);
  addOptionalTextDisplay(container, params.body);

  if (params.includeJoinButton || params.includeRoleButton) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
    const row = new ActionRowBuilder();
    if (params.includeJoinButton) row.addComponents(buildQuickJoinButton());
    if (params.includeRoleButton) {
      const button = buildNotificationRoleButton();
      if (button) row.addComponents(button);
    }
    if (row.components.length) container.addActionRowComponents(row);
  }

  const bottomBanners = buildBannerMedia(params.bottomBannerUrl);
  if (bottomBanners.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  }
  for (const media of bottomBanners) {
    container.addMediaGalleryComponents(media);
  }
  return container;
}

function buildVoteContainer(sessionId, count, requiredVotes, overrides = {}) {
  const body = renderTemplate(overrides.body || config.voteBodyTemplate, {
    notification_role_id: overrides.notificationRoleId || config.notificationRoleId,
    required_votes: requiredVotes,
  });

  const container = new ContainerBuilder();
  const topBanners = buildBannerMedia(config.voteTopBannerUrl);
  for (const media of topBanners) {
    container.addMediaGalleryComponents(media);
  }
  if (topBanners.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  }
  
  addOptionalTextDisplay(container, overrides.title || config.voteTitle);
  addOptionalTextDisplay(container, body);

  container
    .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
    .addActionRowComponents(buildVoteActionRow(sessionId, count, requiredVotes));
    
  const bottomBanners = buildBannerMedia(config.voteBottomBannerUrl);
  if (bottomBanners.length) {
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true));
  }
  for (const media of bottomBanners) {
    container.addMediaGalleryComponents(media);
  }
  return container;
}

async function getStaffCount(guild) {
  const roleId = String(config.staffRoleId || '').trim();
  if (!roleId || !guild) return 0;
  await guild.members.fetch().catch(() => null);
  return guild.members.cache.filter((member) => member.roles.cache.has(roleId)).size;
}

async function fetchChannel(client, channelId) {
  const id = String(channelId || '').trim();
  if (!id) return null;
  return await client.channels.fetch(id).catch(() => null);
}

// Banner media galleries in this module point at signed CDN URLs that
// expire (and a few at Wispbyte file-manager pages, which are not
// images at all). Discord rejects the whole message when a gallery URL
// is dead, so validate each URL once per process and drop dead ones;
// if a send still fails, retry with every gallery stripped.
const bannerCheckCache = new Map();
async function isUsableBannerUrl(url) {
  const u = String(url || '').trim();
  if (!u) return false;
  if (bannerCheckCache.has(u)) return bannerCheckCache.get(u);
  let ok = false;
  try {
    const r = await fetch(u, { headers: { Range: 'bytes=0-1023' } });
    const ct = (r.headers.get('content-type') || '').toLowerCase();
    ok = r.ok && (ct.startsWith('image/') || ct === 'application/octet-stream');
  } catch { ok = false; }
  bannerCheckCache.set(u, ok);
  return ok;
}

async function sanitizeBannerComponents(components, guild) {
  const walk = async (arr) => {
    const out = [];
    for (const comp of arr || []) {
      if (!comp || typeof comp !== 'object') continue;
      if (comp.type === 12 && Array.isArray(comp.items)) {
        const items = [];
        for (const item of comp.items) {
          const url = item?.media?.url || item?.url;
          if (url && await isUsableBannerUrl(url)) { items.push(item); continue; }
          // Signed CDN URLs expire - heal from the banner channel (fresh
          // attachment URL by filename) instead of dropping the banner.
          if (url && guild) {
            const healed = await resolveBannerUrl(url, guild).catch(() => null);
            if (healed) {
              items.push(item.media?.url
                ? { ...item, media: { ...item.media, url: healed } }
                : { ...item, url: healed });
            }
          }
        }
        if (items.length) out.push({ ...comp, items });
        continue;
      }
      const copy = { ...comp };
      if (Array.isArray(copy.components)) copy.components = await walk(copy.components);
      out.push(copy);
    }
    return out;
  };
  const json = (components || []).map((c) => (typeof c?.toJSON === 'function' ? c.toJSON() : c));
  return walk(json);
}

function stripBannerGalleries(components) {
  const walk = (arr) => (arr || [])
    .map((c) => (typeof c?.toJSON === 'function' ? c.toJSON() : c))
    .filter((c) => c && c.type !== 12)
    .map((c) => {
      const copy = { ...c };
      if (Array.isArray(copy.components)) copy.components = walk(copy.components);
      return copy;
    });
  return walk(components);
}

async function sendV2Message(channel, payload) {
  let clean = payload;
  try { clean = { ...payload, components: await sanitizeBannerComponents(payload.components, channel.guild || null) }; } catch {}
  const sent = await channel
    .send({
      ...clean,
      flags: MessageFlags.IsComponentsV2,
    })
    .catch((error) => {
      console.error('Failed to send V2 message:', error);
      return null;
    });
  if (sent) return sent;
  try {
    return await channel.send({
      ...clean,
      components: stripBannerGalleries(clean.components),
      flags: MessageFlags.IsComponentsV2,
    }).catch(() => null);
  } catch { return null; }
}

async function getPanelRecord(guildId) {
  return await store.getPanel(guildId);
}

async function isSessionStartupActive(guildId) {
  if (!store) return false;
  const record = await getPanelRecord(guildId).catch(() => null);
  return record?.statusOverride === 'online';
}

async function savePanelRecord(guildId, channelId, messageId, extra = {}) {
  await store.savePanel(guildId, channelId, messageId, extra);
}

async function setPanelStatusOverride(guildId, statusOverride) {
  const record = await getPanelRecord(guildId);
  if (!record?.channelId || !record?.messageId) return false;
  await savePanelRecord(guildId, record.channelId, record.messageId, { statusOverride });
  return true;
}

async function getVoteDoc(guildId, sessionId) {
  return SessionVote.findOne({ guildId: String(guildId), sessionId: String(sessionId) }).lean().catch(() => null);
}

async function getActiveVote(guildId) {
  return SessionVote.findOne({ guildId: String(guildId), active: true }).sort({ createdAt: -1 }).lean().catch(() => null);
}

async function getLatestVote(guildId) {
  return SessionVote.findOne({ guildId: String(guildId) }).sort({ createdAt: -1 }).lean().catch(() => null);
}

async function createVoteDoc(params) {
  const doc = await SessionVote.create({
    guildId: String(params.guildId),
    sessionId: String(params.sessionId),
    channelId: params.channelId || '',
    messageId: params.messageId || '',
    requiredVotes: params.requiredVotes,
    voters: [],
    active: true,
    title: params.title || '',
    body: params.body || '',
    notificationRoleId: params.notificationRoleId || '',
    createdById: params.createdById || '',
    createdByUsername: params.createdByUsername || '',
  }).catch(() => null);
  return doc ? doc.toObject() : null;
}

async function updateVoteDoc(params) {
  await SessionVote.updateOne(
    { guildId: String(params.guildId), sessionId: String(params.sessionId) },
    { $set: { ...params.update, updatedAt: new Date() } },
  ).catch(() => null);
}

async function deleteVoteDoc(guildId, sessionId) {
  await SessionVote.deleteOne({ guildId: String(guildId), sessionId: String(sessionId) }).catch(() => null);
}

// Dashboard-created session votes land in the SessionVote collection
// with no messageId; the panel only EDITS its container to show the
// vote, and edits never ping. So when the tick discovers an active
// vote that was never announced, send a FRESH vote message (same
// payload as the /session-vote slash path) so the role + @here ping
// actually fires, then record its messageId like the slash path does.
async function announceActiveVoteIfNeeded(client, guild) {
  try {
    const vote = await getActiveVote(guild.id);
    if (!vote || vote.messageId) return;
    const channel = await fetchChannel(client, config.sessionsChannelId);
    if (!channel || !(channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)) return;
    const count = Array.isArray(vote.voters) ? vote.voters.length : 0;
    // Env wins; dashboard-created votes carry the API's ping role on
    // the doc, so fall back to it if this host's env var is unset.
    const pingRoleId = config.notificationRoleId || vote.notificationRoleId || '';
    const sent = await sendV2Message(channel, {
      components: [buildVoteContainer(vote.sessionId, count, vote.requiredVotes || 1, { notificationRoleId: pingRoleId })],
      allowedMentions: {
        roles: pingRoleId ? [pingRoleId] : [],
        parse: ['everyone'],
      },
    });
    console.log(`[Sessions] Announced dashboard vote ${vote.sessionId} in ${channel.id} pinging role ${pingRoleId || '(none resolved)'} + @everyone${pingRoleId ? '' : ' - WARNING: no ping role, only @here will ping'}`);
    if (!sent) return;
    await updateVoteDoc(vote.sessionId, { messageId: sent.id, channelId: sent.channel.id }).catch(() => null);
  } catch {}
}

async function updatePanelMessage(client, guild, logger, statusOverride = undefined) {
  const record = await getPanelRecord(guild.id);
  if (!record?.messageId || !record?.channelId) return false;

  const channel = await fetchChannel(client, record.channelId);
  if (!channel || !(channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)) return false;
  
  const message = await channel.messages.fetch(record.messageId).catch(() => null);
  if (!message) return false;

  const data = await fetchErlcServerData(guild.id);
  const staffCount = await getStaffCount(guild);
  const panelComponents = await sanitizeBannerComponents([
    buildPanelContainer({
      data,
      staffCount,
      statusOverride: statusOverride !== undefined ? statusOverride : (record.statusOverride ?? null),
    }),
  ], guild).catch(() => null);
  await message
    .edit({
      components: panelComponents || [
        buildPanelContainer({
          data,
          staffCount,
          statusOverride: statusOverride !== undefined ? statusOverride : (record.statusOverride ?? null),
        }),
      ],
      flags: MessageFlags.IsComponentsV2,
    })
    .catch((err) => logger.warn(`Failed updating session panel: ${err?.message || String(err)}`));
  await announceActiveVoteIfNeeded(client, guild);
  return true;
}

async function createOrReplacePanel(client, guild, logger, statusOverride = undefined) {
  const channel = await fetchChannel(client, config.sessionsChannelId);
  if (!channel || !(channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)) {
    throw new Error('Sessions channel is missing or not a text channel.');
  }

  const old = await getPanelRecord(guild.id);
  if (old?.channelId && old?.messageId) {
    const oldChannel = await fetchChannel(client, old.channelId);
    const oldMessage = oldChannel ? await oldChannel.messages.fetch(old.messageId).catch(() => null) : null;
    if (oldMessage) await oldMessage.delete().catch(() => null);
  }

  const data = await fetchErlcServerData(guild.id);
  const staffCount = await getStaffCount(guild);
  const resolvedStatusOverride =
    statusOverride !== undefined ? statusOverride : (old?.statusOverride ?? null);
    
  const sent = await sendV2Message(channel, {
    components: [buildPanelContainer({ data, staffCount, statusOverride: resolvedStatusOverride })],
  });
  
  if (!sent) throw new Error('Failed to send the live panel.');
  await savePanelRecord(guild.id, sent.channel.id, sent.id, { statusOverride: resolvedStatusOverride });
  logger.info(`Created session panel in ${sent.channel.id}.`);
  await announceActiveVoteIfNeeded(client, guild).catch(() => null);
  cleanupOrphanPanels(channel, sent.id, logger).catch(() => {});
  return sent;
}

// Panels from previous deployments/hosts aren't in the panel record, so
// nothing ever edits or deletes them - they linger banner-less duplicates.
// On each fresh panel creation, delete other bot-authored messages in the
// sessions channel that look like the live panel (stat buttons + title).
async function cleanupOrphanPanels(channel, keepMessageId, logger) {
  const msgs = await channel.messages.fetch({ limit: 50 }).catch(() => null);
  if (!msgs) return;
  for (const m of msgs.values()) {
    if (m.id === keepMessageId) continue;
    if (m.author?.id !== channel.client.user.id) continue;
    const raw = JSON.stringify(m.components || []);
    if (raw.includes('session:players') && raw.includes('Live Server Status')) {
      await m.delete().catch(() => null);
      logger?.info?.(`[sessionManagement] Deleted orphaned session panel ${m.id}.`);
    }
  }
}

async function refreshOrCreatePanel(client, guild, logger, statusOverride = undefined) {
  const updated = await updatePanelMessage(client, guild, logger, statusOverride).catch(() => false);
  if (updated) return true;
  await createOrReplacePanel(client, guild, logger, statusOverride).catch(() => null);
  return true;
}

async function deleteVoteMessage(client, voteDoc) {
  if (!voteDoc?.channelId || !voteDoc?.messageId) return;
  const channel = await fetchChannel(client, voteDoc.channelId);
  const message = channel ? await channel.messages.fetch(voteDoc.messageId).catch(() => null) : null;
  if (message) await message.delete().catch(() => null);
}

async function closeActiveVote(client, guildId) {
  const vote = await getActiveVote(guildId);
  if (!vote) return null;
  await deleteVoteMessage(client, vote);
  await updateVoteDoc({ guildId, sessionId: vote.sessionId, update: { active: false } });
  return vote;
}

async function buildStartupVotersLine(guildId) {
  const vote = (await getActiveVote(guildId)) || (await getLatestVote(guildId));
  if (!vote?.voters?.length) return 'No voters';
  return vote.voters.map((entry) => `<@${entry.userId}>`).join(', ');
}

async function sendAnnouncement(params) {
  const channel = await fetchChannel(params.client, params.channelId);
  if (!channel || !(channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)) {
    throw new Error('Announcement channel is missing or not a text channel.');
  }

  const sent = await sendV2Message(channel, {
    components: [params.container],
    allowedMentions: {
      roles: config.notificationRoleId ? [config.notificationRoleId] : [],
      parse: params.allowEveryone ? ['everyone'] : [],
    },
  });
  
  if (!sent) throw new Error('Failed to send the announcement message.');
  return sent;
}

async function sendStartupAnnouncement(params) {
  const voters = params.votersText || (await buildStartupVotersLine(params.guild.id));
  const body = renderTemplate(config.startupBodyTemplate, {
    notification_role_id: config.notificationRoleId,
    voters,
    server_name: config.serverName,
    server_owner: config.serverOwner,
    join_code: config.joinCode,
  });
  
  const container = buildAnnouncementContainer({
    title: config.startupTitle,
    body,
    includeJoinButton: true,
    includeRoleButton: false,
    topBannerUrl: config.startupTopBannerUrl,
    bottomBannerUrl: config.startupBottomBannerUrl,
  });
  
  const sent = await sendAnnouncement({
    client: params.client,
    channelId: config.sessionsChannelId,
    container,
    allowEveryone: true,
  });
  // Session is starting: DM trainees whose training is due (never passed
  // or past the recert cycle). Fire-and-forget, deduped per day.
  try { require('../utils/sessionTrainingReminders').runSessionTrainingReminders(params.client, params.guild).catch(() => null); } catch {}
  return sent;
}

async function sendThresholdDms(client, guild, voters) {
  for (const entry of voters) {
    const userId = String(entry.userId || '').trim();
    if (!userId) continue;
    const user = guild.members.cache.get(userId)?.user || (await client.users.fetch(userId).catch(() => null));
    if (!user) continue;
    
    const dmContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          renderTemplate(config.voterDmText, { user_mention: `<@${userId}>` }),
        ),
      )
      .addSeparatorComponents(new SeparatorBuilder().setDivider(true))
      .addActionRowComponents(new ActionRowBuilder().addComponents(buildQuickJoinButton()));
      
    await user.send({ components: [dmContainer], flags: MessageFlags.IsComponentsV2 }).catch(() => null);
  }
}

async function toggleNotificationRole(interaction) {
  const roleId = String(config.notificationRoleId || '').trim();
  if (!interaction.inGuild() || !interaction.guild || !roleId) return false;
  if (!interaction.isButton() || interaction.customId !== TOGGLE_ROLE_BUTTON_ID) return false;
  
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  const role = interaction.guild.roles.cache.get(roleId) || (await interaction.guild.roles.fetch(roleId).catch(() => null));
  
  if (!member || !role) {
    await interaction.reply({ content: 'The session ping role is not configured correctly.', flags: 64 }).catch(() => null);
    return true;
  }

  const hasRole = member.roles.cache.has(roleId);
  if (hasRole) {
    await member.roles.remove(roleId).catch(() => null);
  } else {
    await member.roles.add(roleId).catch(() => null);
  }

  await interaction
    .reply({
      content: hasRole
        ? `Removed ${role} from you.`
        : `Added ${role} to you.`,
      flags: 64,
      allowedMentions: { parse: [] },
    })
    .catch(() => null);
    
  return true;
}

async function handleVoteButton(interaction, client) {
  if (!interaction.isButton() || !interaction.customId.startsWith(VOTE_BUTTON_PREFIX)) return false;
  if (!interaction.inGuild() || !interaction.guild) return false;
  
  const sessionId = interaction.customId.slice(VOTE_BUTTON_PREFIX.length);
  const vote = await getVoteDoc(interaction.guild.id, sessionId);
  
  if (!vote) {
    await interaction.reply({ content: 'This session vote is no longer active.', flags: 64 }).catch(() => null);
    return true;
  }
  if (!vote.active) {
    await interaction.reply({ content: 'This session vote is no longer active.', flags: 64 }).catch(() => null);
    return true;
  }

  const requiredVotes = Math.max(0, Number(vote.requiredVotes || 0));
  if (!requiredVotes) {
    await interaction
      .reply({
        content: 'This session vote is missing its required voter count. Please create a new one with `/session vote`.',
        flags: 64,
      })
      .catch(() => null);
    return true;
  }
  
  const now = Date.now();
  const cooldownMap = client.sessionVoteCooldowns || (client.sessionVoteCooldowns = new Map());
  const lastAt = cooldownMap.get(interaction.user.id) || 0;
  
  if (now - lastAt < Math.max(1_000, config.voteCooldownMs)) {
    await interaction
      .reply({
        content: `You are on cooldown. Try again <t:${Math.floor((lastAt + config.voteCooldownMs) / 1000)}:R>.`,
        flags: 64,
      })
      .catch(() => null);
    return true;
  }
  cooldownMap.set(interaction.user.id, now);

  const hasVoted = vote.voters.some((entry) => entry.userId === interaction.user.id);
  const nextVoters = hasVoted
    ? vote.voters.filter((entry) => entry.userId !== interaction.user.id)
    : [...vote.voters, { userId: interaction.user.id, timestamp: now }];
    
  await updateVoteDoc({
    guildId: interaction.guild.id,
    sessionId,
    update: { voters: nextVoters },
  });
  
  const channel = await fetchChannel(client, vote.channelId);
  const message = channel ? await channel.messages.fetch(vote.messageId).catch(() => null) : null;
  
  if (message) {
    const voteOverrides = { title: vote.title || '', body: vote.body || '', notificationRoleId: vote.notificationRoleId || '' };
    const voteComponents = await sanitizeBannerComponents([
      buildVoteContainer(sessionId, nextVoters.length, requiredVotes, voteOverrides),
    ], interaction.guild).catch(() => null);
    await message
      .edit({
        components: voteComponents || [buildVoteContainer(sessionId, nextVoters.length, requiredVotes, voteOverrides)],
        flags: MessageFlags.IsComponentsV2,
      })
      .catch(() => null);
  }

  await interaction
    .reply({
      content: hasVoted ? '**Successfully** removed your vote!' : '**Successfully** counted your vote!',
      flags: 64,
    })
    .catch(() => null);
    
  if (!hasVoted && nextVoters.length >= requiredVotes) {
    await sendStartupAnnouncement({
      client,
      guild: interaction.guild,
      votersText: nextVoters.map((entry) => `<@${entry.userId}>`).join(', ') || 'No voters',
    }).catch(() => null);
    
    await sendThresholdDms(client, interaction.guild, nextVoters).catch(() => null);
    if (message) await message.delete().catch(() => null);
    await updateVoteDoc({ guildId: interaction.guild.id, sessionId, update: { active: false } });
    await setPanelStatusOverride(interaction.guild.id, 'online').catch(() => null);
    await refreshOrCreatePanel(client, interaction.guild, { warn: () => {}, info: () => {} }, 'online').catch(() => null);
  }

  return true;
}

async function handleViewVotersButton(interaction) {
  if (!interaction.isButton() || !interaction.customId.startsWith(VIEW_VOTERS_BUTTON_PREFIX)) return false;
  if (!interaction.inGuild() || !interaction.guild) return false;
  
  const sessionId = interaction.customId.slice(VIEW_VOTERS_BUTTON_PREFIX.length);
  const vote = await getVoteDoc(interaction.guild.id, sessionId);
  
  if (!vote) {
    await interaction.reply({ content: 'This session vote is no longer active.', flags: 64 }).catch(() => null);
    return true;
  }
  if (!vote.active) {
    await interaction.reply({ content: 'This session vote is no longer active.', flags: 64 }).catch(() => null);
    return true;
  }

  if (!vote.voters.length) {
    await interaction.reply({ content: 'No votes have been cast yet.', flags: 64 }).catch(() => null);
    return true;
  }

  const content = `**Current Voters (${vote.voters.length}):**\n${vote.voters
    .map((entry) => `<@${entry.userId}>`)
    .join('\n')}`;
    
  await interaction.reply({ content, flags: 64, allowedMentions: { parse: [] } }).catch(() => null);
  return true;
}

async function handlePanelCommand(interaction, ctx) {
  await interaction.deferReply({ flags: 64 }).catch(() => null);
  await createOrReplacePanel(ctx.client, interaction.guild, ctx.logger);
  await interaction.editReply({ content: '**Successfully** created the session panel.' }).catch(() => null);
}

async function handleStartupCommand(interaction, ctx) {
  await interaction.deferReply({ flags: 64 }).catch(() => null);
  await sendStartupAnnouncement({ client: ctx.client, guild: interaction.guild });
  await closeActiveVote(ctx.client, interaction.guild.id).catch(() => null);
  await setPanelStatusOverride(interaction.guild.id, 'online').catch(() => null);
  await refreshOrCreatePanel(ctx.client, interaction.guild, ctx.logger, 'online').catch(() => null);
  await interaction.editReply({ content: '**Successfully** hosted a session startup.' }).catch(() => null);
}

async function handleFullCommand(interaction, ctx) {
  const body = renderTemplate(config.fullBodyText, {
    relative_timestamp: formatRelativeNow(),
  });
  
  const container = buildAnnouncementContainer({
    title: config.fullTitle,
    body,
    includeJoinButton: true,
    includeRoleButton: false,
    topBannerUrl: config.fullTopBannerUrl,
    bottomBannerUrl: config.fullBottomBannerUrl,
  });
  
  await sendAnnouncement({
    client: ctx.client,
    channelId: config.sessionsChannelId,
    container,
    allowEveryone: false,
  });
  
  await interaction.reply({ content: '**Successfully** marked the session full.', flags: 64 }).catch(() => null);
}

async function handleBoostCommand(interaction, ctx) {
  const body = renderTemplate(config.boostBodyTemplate, {
    notification_role_id: config.notificationRoleId,
  });
  
  const container = buildAnnouncementContainer({
    title: config.boostTitle,
    body,
    includeJoinButton: true,
    includeRoleButton: false,
    topBannerUrl: config.boostTopBannerUrl,
    bottomBannerUrl: config.boostBottomBannerUrl,
  });
  
  await sendAnnouncement({
    client: ctx.client,
    channelId: config.sessionsChannelId,
    container,
    allowEveryone: true,
  });
  
  await interaction.reply({ content: '**Successfully** sent the session boost.', flags: 64 }).catch(() => null);
}

async function handleShutdownCommand(interaction, ctx) {
  const container = buildAnnouncementContainer({
    title: config.shutdownTitle,
    body: config.shutdownBodyText,
    includeJoinButton: false,
    includeRoleButton: true,
    topBannerUrl: config.shutdownTopBannerUrl,
    bottomBannerUrl: config.shutdownBottomBannerUrl,
  });
  
  await sendAnnouncement({
    client: ctx.client,
    channelId: config.sessionsChannelId,
    container,
    allowEveryone: false,
  });
  
  await setPanelStatusOverride(interaction.guild.id, 'offline').catch(() => null);
  await refreshOrCreatePanel(ctx.client, interaction.guild, ctx.logger, 'offline').catch(() => null);

  // NEW: Trigger Shift Grinding Watch
  shifts.startShiftGrindingWatch(ctx.client, interaction.guild, Date.now()).catch(err => {
    ctx.logger.error('Failed to start shift grinding watch:', err);
  });
  
  await interaction.reply({ content: '**Successfully** hosted a session shutdown.', flags: 64 }).catch(() => null);
}

async function handleVoteCommand(interaction, ctx) {
  await interaction.deferReply({ flags: 64 }).catch(() => null);
  const existing = await getActiveVote(interaction.guild.id);
  
  if (existing) {
    await interaction.editReply({ content: 'There is already an active session vote.' }).catch(() => null);
    return;
  }

  const channel = await fetchChannel(ctx.client, config.sessionsChannelId);
  if (!channel || !(channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)) {
    await interaction.editReply({ content: 'The vote channel is missing or not a text channel.' }).catch(() => null);
    return;
  }

  const sessionId = crypto.randomBytes(6).toString('hex');
  const requiredVotes = interaction.options.getInteger('required_voters', true);
  
  console.log(`[Sessions] Creating vote ${sessionId} in ${channel.id} pinging role ${config.notificationRoleId || '(SESSION_NOTIFICATION_ROLE_ID unset on this host)'} + @everyone`);
  const sent = await sendV2Message(channel, {
    components: [buildVoteContainer(sessionId, 0, requiredVotes)],
    allowedMentions: {
      roles: config.notificationRoleId ? [config.notificationRoleId] : [],
      parse: ['everyone'],
    },
  });
  
  if (!sent) {
    await interaction.editReply({ content: 'Failed to create the session vote.' }).catch(() => null);
    return;
  }

  await createVoteDoc({
    guildId: interaction.guild.id,
    sessionId,
    channelId: sent.channel.id,
    messageId: sent.id,
    requiredVotes,
    createdById: interaction.user.id,
    createdByUsername: interaction.user.username,
  });
  
  await interaction
    .editReply({ content: `**Successfully** hosted a session vote requiring **${requiredVotes}** voters.` })
    .catch(() => null);
}

const moduleDef = {
  id: 'sessionManagement',
  isSessionStartupActive,
  requiredIntents: ['Guilds', 'GuildMembers'],
  slashCommands: [slash],
  enabled: (ctx) => {
    if (!config.enabled) return false;
    if (!config.guildId.trim()) {
      ctx.logger.warn('Session management disabled: guildId is not set.');
      return false;
    }
    if (!config.sessionsChannelId.trim()) {
      ctx.logger.warn('Session management disabled: sessionsChannelId is not set.');
      return false;
    }
    // ER:LC key resolves per-guild at fetch time (env or /config DB) -
    // a missing env key must not disable the whole module (that also
    // stops /session from registering entirely).
    if (config.storageMode === 'mongo' && mongoose.connection.readyState !== 1) {
      ctx.logger.warn('Session management: MongoDB not connected yet - storage initialises on first sync once connected.');
    }
    if (config.storageMode !== 'json' && config.storageMode !== 'mongo') {
      ctx.logger.warn('Session management disabled: storageMode must be "json" or "mongo".');
      return false;
    }
    return true;
  },
  init: async (ctx) => {
    store = createStore();
    await store.init();
    let interval = null;
    let running = false;
    
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const guild = await ctx.client.guilds.fetch(config.guildId.trim()).catch(() => null);
        if (!guild) return;
        const updated = await updatePanelMessage(ctx.client, guild, ctx.logger);
        if (!updated) {
          await createOrReplacePanel(ctx.client, guild, ctx.logger).catch(() => null);
        }
      } catch (err) {
        ctx.logger.warn(`Session panel refresh failed: ${err?.message || String(err)}`);
      } finally {
        running = false;
      }
    };
    
    const onInteractionCreate = async (interaction) => {
      if (interaction.isButton()) {
        if (await toggleNotificationRole(interaction)) return;
        if (await handleVoteButton(interaction, ctx.client)) return;
        if (await handleViewVotersButton(interaction)) return;
        return;
      }

      if (!interaction.isChatInputCommand() || interaction.commandName !== 'session') return;
      
      if (!interaction.inGuild() || !interaction.guild || interaction.guild.id !== config.guildId.trim()) {
        await interaction.reply({ content: 'This command can only be used in the configured guild.', flags: 64 }).catch(() => null);
        return;
      }

      const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
      if (!hasAccess(member)) {
        await interaction.reply({ content: 'You do not have permission to use this command.', flags: 64 }).catch(() => null);
        return;
      }

      const subcommand = interaction.options.getSubcommand();
      const handlers = {
        panel: handlePanelCommand,
        startup: handleStartupCommand,
        full: handleFullCommand,
        boost: handleBoostCommand,
        shutdown: handleShutdownCommand,
        vote: handleVoteCommand,
      };
      const handler = handlers[subcommand];
      if (!handler) return;

      try {
        await handler(interaction, ctx);
      } catch (err) {
        ctx.logger.warn(`Session /${subcommand} failed: ${err?.message || String(err)}`);
        const errorPayload = { content: `Something went wrong running that: \`${err?.message || 'unknown error'}\``, flags: 64 };
        if (interaction.deferred || interaction.replied) {
          await interaction.editReply(errorPayload).catch(() => null);
        } else {
          await interaction.reply(errorPayload).catch(() => null);
        }
      }
    };

    return {
      events: {
        ready: () => {
          ctx.logger.info('Session management module ready.');
          try {
            const guild = ctx.client.guilds.cache.get(config.guildId) || ctx.client.guilds.cache.first();
            const me = guild?.members?.me;
            if (!config.notificationRoleId) {
              console.error('[Sessions] WARNING: SESSION_NOTIFICATION_ROLE_ID is not set on this host. Slash-command votes will ping @everyone only (no Session Ping role). Set the env var to the role id.');
            } else if (guild && me) {
              const role = guild.roles.cache.get(config.notificationRoleId);
              if (!role) console.error(`[Sessions] WARNING: ping role ${config.notificationRoleId} not found in guild - vote pings will not notify that role.`);
              else if (role.position >= me.roles.highest.position) console.error(`[Sessions] WARNING: ping role "${role.name}" (position ${role.position}) is at or above the bot's highest role (${me.roles.highest.position}). Discord silently suppresses pings for roles above the bot - move the bot's role above it in Server Settings > Roles.`);
              else console.log(`[Sessions] Vote ping role "${role.name}" OK (position ${role.position} < bot highest ${me.roles.highest.position}).`);
            }
          } catch {}
          tick().catch(() => null);
          interval = setInterval(() => {
            tick().catch(() => null);
          }, Math.max(10_000, config.updateIntervalMs));
        },
        interactionCreate: (interaction) => {
          onInteractionCreate(interaction).catch((err) => {
            ctx.logger.warn(`Session interaction failed: ${err?.message || String(err)}`);
          });
        },
      },
      stop: async () => {
        if (interval) clearInterval(interval);
        interval = null;
      },
    };
  },
};

module.exports = moduleDef;