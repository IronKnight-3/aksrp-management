const { runHandlers } = require('./dispatch');
const botControl = require('../../utils/botControl');
const { applyDeveloperAccess } = require('../../utils/developerAccess');
const { ContainerBuilder, MOD_LOG_CHANNEL_ID, MessageFlags, SeparatorBuilder, SeparatorSpacingSize, TextDisplayBuilder, client } = require('../shared');

const selectMenuHandlers = [
  ...require('./selectMenus/automod'),
  ...require('./selectMenus/config'),
  ...require('./selectMenus/help'),
  ...require('./selectMenus/tickets'),
  ...require('./selectMenus/watchdog'),
  ...require('./selectMenus/reportPunish'),
  ...require('./selectMenus/embedMenuResponses'),
  ...require('./selectMenus/trainingChecklist'),
];
const buttonHandlers = [
  ...require('./buttons/appeals'),
  ...require('./buttons/activityCheck'),
  ...require('./buttons/applications'),
  ...require('./buttons/automod'),
  ...require('./buttons/banRequests'),
  ...require('./buttons/embeds'),
  ...require('./buttons/erlc'),
  ...require('./buttons/giveaways'),
  ...require('./buttons/infractions'),
  ...require('./buttons/infractionApprovals'),
  ...require('./buttons/loa'),
  ...require('./buttons/partnerships'),
  ...require('./buttons/shifts'),
  ...require('./buttons/suggestions'),
  ...require('./buttons/tickets'),
  ...require('./buttons/training'),
  ...require('./buttons/verification'),
  ...require('./buttons/marketplace'),
  ...require('./buttons/report'),
  ...require('./buttons/watchdog'),
  ...require('./buttons/hrApproval'), // <-- ADDED
  ...require('./buttons/embedButtonResponses'),
];
const modalHandlers = [
  ...require('./modals/appeals'),
  ...require('./modals/automod'),
  ...require('./modals/applications'),
  ...require('./modals/banRequests'),
  ...require('./modals/config'),
  ...require('./modals/embeds'),
  ...require('./modals/infractions'),
  ...require('./modals/infractionApprovals'),
  ...require('./modals/erlc'),
  ...require('./modals/loa'),
  ...require('./modals/partnerships'),
  ...require('./modals/shifts'),
  ...require('./modals/sticky'),
  ...require('./modals/tickets'),
  ...require('./modals/training'),
  ...require('./modals/marketplace'),
  ...require('./modals/report'),
  ...require('./modals/watchdog'),
  ...require('./modals/roleplay'),
  ...require('./modals/hrApproval'), // <-- ADDED
];

// ── Bot-control gate (dashboard Administration → Bot Control) ───────────
// Blocks disabled commands/systems and answers everything with the
// maintenance embed while maintenance mode is on. The server owner
// bypasses. Fails open if the check itself errors.
async function gateInteraction(interaction) {
  try {
    const block = await botControl.getBlockReason(interaction);
    if (!block) return true;
    const text = block.kind === 'maintenance'
      ? botControl.maintenanceLines(block.control)
      : block.kind === 'command'
        ? `### <:hazard:1516053028258451456> Command temporarily disabled\n\`/${block.name}\` is currently disabled by the server owner. Please try again later.`
        : `### <:hazard:1516053028258451456> ${block.label} temporarily disabled\nThis part of the bot is currently disabled by the server owner. Please try again later.`;
    const container = new ContainerBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(text));
    const payload = { components: [container], flags: MessageFlags.IsComponentsV2 };
    if (interaction.isAutocomplete?.()) return true; // unreachable, but autocomplete can't be replied to
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply({ ...payload, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }).catch(() => null);
    } else {
      await interaction.followUp({ ...payload, flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral }).catch(() => null);
    }
    return false;
  } catch (err) {
    console.error('[BotControl] gate error (allowing interaction):', err.message);
    return true;
  }
}

// ── Interaction create ──────────────────────────────────────────────────────
client.on('interactionCreate', async (interaction) => {
  // Web developers get every bot permission except owner-only ones without
  // any Discord role: their member object is made to see one virtual role
  // below the owner's highest. Must run before any gate reads roles.
  await applyDeveloperAccess(interaction);
  if (!(await gateInteraction(interaction))) return;
  try {

  // GLOBAL ANNOUNCEMENT ROUTER (Catches buttons, channel selects, and pings instantly)
  if (interaction.isMessageComponent() && interaction.customId.startsWith('ann_')) {
    try {
      const command = client.commands.get('announcement');
      if (command) {
        return await command.handleAnnouncementComponent(interaction);
      }
    } catch (err) {
      console.error('Announcement component routing fault:', err);
      if (!interaction.replied && !interaction.deferred) {
        return interaction.reply({ content: '<a:xmark:1482372774684000306> An error occurred processing this action.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
    }
  }

  if (interaction.isAutocomplete()) {
    const command = client.commands.get(interaction.commandName);
    if (command && typeof command.autocomplete === 'function') {
      try {
        await command.autocomplete(interaction);
      } catch (err) {
        console.error(`Autocomplete fault /${interaction.commandName}:`, err);
      }
    }
    return;
  }

  if (interaction.isChatInputCommand()) {
    const OVERRIDE_USER_ID = '1173697225914859642';
    const hasOverride = interaction.user.id === OVERRIDE_USER_ID;
    const currentUnix = Math.floor(Date.now() / 1000);
    const commandParts = [`/${interaction.commandName}`];
    try {
      const group = interaction.options.getSubcommandGroup(false);
      const subcommand = interaction.options.getSubcommand(false);
      if (group) commandParts.push(group);
      if (subcommand) commandParts.push(subcommand);
    } catch { /* this command has no subcommand options */ }
    const commandLabel = commandParts.join(' ');
    const channelLabel = interaction.channel ? `<#${interaction.channel.id}>` : 'Direct message';
    const guildLabel = interaction.guild?.name || 'Direct message';

    const logContainer = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### <:directive:1516048006699548794> Command Activity${hasOverride ? ' · Owner' : ''}\n` +
          `-# Slash command invocation recorded <t:${currentUnix}:R>`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `**Command**\n\`${commandLabel}\`\n\n` +
          `**Invoked by**\n<@${interaction.user.id}> · \`${interaction.user.tag}\` · \`${interaction.user.id}\`${hasOverride ? ' · **Owner override**' : ''}\n\n` +
          `**Location**\n${guildLabel} · ${channelLabel}\n\n` +
          `**Time**\n<t:${currentUnix}:F> · <t:${currentUnix}:R>`
        )
      );

    interaction.guild?.channels.fetch(MOD_LOG_CHANNEL_ID)
      .then(ch => ch?.send({ components: [logContainer], flags: [MessageFlags.IsComponentsV2, MessageFlags.SuppressNotifications], allowedMentions: { parse: [] } }))
      .catch(() => null);

    const command = client.commands.get(interaction.commandName);
    if (command) {
      try {
        await command.execute(interaction);
      } catch (err) {
        console.error(`Command execution fault /${interaction.commandName}:`, err);
        // 10062 = the command took >3s to first reply/defer, so Discord
        // expired the interaction token - there is nothing left to reply
        // to. Fix that command to deferReply() before any slow await.
        if (err?.code === 10062) {
          console.error(`[interactions] /${interaction.commandName} missed the 3s first-response window (Unknown interaction). Add await interaction.deferReply(...) at the top of its execute().`);
        } else if (!interaction.replied && !interaction.deferred) {
          await interaction.reply({ content: 'Something went wrong running that command. Please try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
        } else {
          await interaction.followUp({ content: 'Something went wrong running that command. Please try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
        }
      }
    }
    return; 
  }

  // ── Select Menus ─────────────────────────────────────────────────────────
  if (interaction.isStringSelectMenu() || interaction.isChannelSelectMenu() || interaction.isRoleSelectMenu()) {
    return await runHandlers(selectMenuHandlers, interaction);
  }

  // ── Button Clicks ────────────────────────────────────────────────────────
  if (interaction.isButton()) {
    return await runHandlers(buttonHandlers, interaction);
  }

  // ── Modal Submissions ────────────────────────────────────────────────────
  if (interaction.isModalSubmit()) {
    return await runHandlers(modalHandlers, interaction);
  }
  } catch (err) {
    console.error(`Interaction dispatch fault (${interaction.customId || interaction.commandName || interaction.type}):`, err);
    if (!interaction.isRepliable?.()) return;
    const response = {
      content: 'Something went wrong while processing that interaction. Please try again or contact staff.',
      ...(interaction.guild ? { flags: MessageFlags.Ephemeral } : {})
    };
    if (!interaction.replied && !interaction.deferred) {
      await interaction.reply(response).catch(() => null);
    } else {
      await interaction.followUp(response).catch(() => null);
    }
  }
});