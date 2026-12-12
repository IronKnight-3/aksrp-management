// /vcdispatch — VC voice dispatch: join a VC, hear new CAD calls read
// aloud, and (with @discordjs/opus + a transcriber: GROK_API_KEY, or
// local @huggingface/transformers Whisper) understand ten-codes spoken
// in the channel. See utils/vcDispatch.js.
// Replies are ephemeral Components V2 containers, same style as the
// bot's other panels (about, activity-check, infractions).
const {
  SlashCommandBuilder, MessageFlags,
  ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize,
  ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { requireConfiguredRole } = require('../utils/permissions');
const vc = require('../utils/vcDispatch');

const smallDivider = () => new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true);
const text = (content) => new TextDisplayBuilder().setContent(content);
const V2_EPHEMERAL = [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2];

function panel(title, body, buttons = []) {
  const container = new ContainerBuilder().addTextDisplayComponents(text(title));
  if (body) container.addSeparatorComponents(smallDivider()).addTextDisplayComponents(text(body));
  if (buttons.length) container.addActionRowComponents(new ActionRowBuilder().addComponents(...buttons));
  return container;
}
const pill = (customId, label, style = ButtonStyle.Secondary) =>
  new ButtonBuilder().setCustomId(customId).setStyle(style).setLabel(label).setDisabled(true);

module.exports = {
  data: new SlashCommandBuilder()
    .setName('vcdispatch')
    .setDescription('VC voice dispatch (CAD read-out + ten-codes)')
    .addSubcommand((s) => s.setName('join').setDescription('Join your current voice channel as dispatcher'))
    .addSubcommand((s) => s.setName('leave').setDescription('Leave the VC and stop voice dispatch'))
    .addSubcommand((s) => s.setName('status').setDescription('Show voice dispatch status')),

  async execute(interaction) {
    if (!(await requireConfiguredRole(interaction, 'moderationRoles'))) return;
    const sub = interaction.options.getSubcommand();

    if (sub === 'join') {
      const channel = interaction.member.voice?.channel;
      if (!channel) {
        return interaction.reply({
          components: [panel('## Voice Dispatch', 'Join a voice channel first, then run `/vcdispatch join`.')],
          flags: V2_EPHEMERAL,
        });
      }
      try {
        await vc.joinVc(interaction.guild, channel);
      } catch (e) {
        return interaction.reply({
          components: [panel('## Voice Dispatch', `Could not join the voice channel.\n> ${e.message}`)],
          flags: V2_EPHEMERAL,
        });
      }
      const listening = vc.hasListening();
      const vs = interaction.guild.voiceStates.cache.get(interaction.client.user.id);
      const deafened = !!(vs?.deaf || vs?.selfDeaf);
      const listeningLine = listening
        ? `Spoken ten-codes are transcribed (**${vc.transcriberName()}**) and acted on — call creation, \`10-19\` enroute, \`10-8\` / \`10-7\` with callsign. Try saying “Dispatch, show me ten-eight” — dispatch actions the code and reads “10-8 — In service” back.`
        : vc.hasVoiceLib()
          ? 'Listening is **off** — install `opusscript` and set `GROK_API_KEY` in the bot `.env` (or `npm i @huggingface/transformers` for free local Whisper) to enable spoken ten-codes.'
          : 'Voice libraries are not installed — run `npm i @discordjs/voice opusscript mpg123-decoder` on the bot host.';
      return interaction.reply({
        components: [panel(
          '## Voice Dispatch — Active',
          `> **Channel:** <#${channel.id}>\n` +
          `> **Read-out:** New CAD calls are read aloud automatically.\n` +
          `> **Listening:** ${listeningLine}\n` +
          (deafened ? '> <:hazard:1516053028258451456> **The bot is deafened in Discord right now** — Discord sends no voice audio while deafened, so spoken ten-codes will NOT be heard even though listening is on. Right-click the bot in the voice channel and turn **Deafen** off.\n\n' : '\n') +
          `-# Use \`/vcdispatch leave\` to stop.`,
          [
            pill('vcdispatch_channel', `# ${channel.name}`.slice(0, 80)),
            pill('vcdispatch_listening', listening ? 'Listening: On' : 'Listening: Off', listening ? ButtonStyle.Success : ButtonStyle.Secondary),
          ],
        )],
        flags: V2_EPHEMERAL,
      });
    }

    if (sub === 'leave') {
      const left = vc.leaveVc(interaction.guild.id);
      return interaction.reply({
        components: [panel(
          '## Voice Dispatch',
          left
            ? 'Left the voice channel — CAD calls will no longer be read aloud here.'
            : 'Voice dispatch is not active in this server. Run `/vcdispatch join` from a voice channel to start it.',
        )],
        flags: V2_EPHEMERAL,
      });
    }

    const session = vc.getSession(interaction.guild.id);
    if (!session) {
      return interaction.reply({
        components: [panel('## Voice Dispatch', 'Voice dispatch is **not active**. Run `/vcdispatch join` from a voice channel to start it.')],
        flags: V2_EPHEMERAL,
      });
    }
    const listening = vc.hasListening();
    const vsNow = interaction.guild.voiceStates.cache.get(interaction.client.user.id);
    const deafenedNow = !!(vsNow?.deaf || vsNow?.selfDeaf);
    return interaction.reply({
      components: [panel(
        '## Voice Dispatch — Active',
        `> **Channel:** <#${session.channelId}>\n` +
        `> **Voice-to-text:** ${listening ? `on (${vc.transcriberName()})` : 'off (needs `opusscript` + `GROK_API_KEY` or `@huggingface/transformers`)'}${deafenedNow ? '\n> <:hazard:1516053028258451456> **The bot is deafened in Discord** — no voice audio reaches it while deafened, so ten-codes will not be heard. Right-click the bot in the voice channel and turn **Deafen** off.' : ''}\n\n` +
        `-# Use \`/vcdispatch leave\` to stop.`,
        [
          pill('vcdispatch_channel', 'In voice channel'),
          pill('vcdispatch_listening', listening ? 'Listening: On' : 'Listening: Off', listening ? ButtonStyle.Success : ButtonStyle.Secondary),
        ],
      )],
      flags: V2_EPHEMERAL,
    });
  },
};
