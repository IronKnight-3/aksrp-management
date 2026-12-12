const { SlashCommandBuilder, PermissionFlagsBits, MessageFlags, ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize } = require('discord.js');
const ErlcPunishment = require('../models/ErlcPunishment');
const Verification = require('../models/Verification');
const erlc = require('../utils/erlc');
const { buildRobloxProfileLink } = require('../utils/erlcPunishments');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('roblox-info')
    .setDescription('Look up a Roblox user and their ERLC punishment history.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addStringOption(option =>
      option.setName('username')
        .setDescription('The Roblox username to search for')
        .setRequired(true)),

  async execute(interaction) {
    const username = interaction.options.getString('username').trim();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const resolved = await erlc.resolveRobloxUsername(username).catch(() => null);
    if (!resolved) {
      return interaction.editReply({ content: `Couldn't find a Roblox user named \`${username}\`.` });
    }

    const [linkedAccount, punishments] = await Promise.all([
      Verification.findOne({ robloxId: resolved.id }).catch(() => null),
      ErlcPunishment.find({ robloxId: resolved.id }).sort({ timestamp: -1 }).limit(15).catch(() => [])
    ]);

    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `### <:id_card:1515840433547116685> ${resolved.name}\n` +
          `> **Roblox ID:** \`${resolved.id}\`\n` +
          `> **Profile:** [View on Roblox](${buildRobloxProfileLink(resolved.id)})\n` +
          `> **Linked Discord:** ${linkedAccount ? `<@${linkedAccount.discordId}>` : '*Not linked*'}`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));

    if (punishments.length === 0) {
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent('**Punishment History**\n*No punishments on record.*')
      );
    } else {
      const typeLabels = { warning: 'Warning', kick: 'Kick', ban: 'Ban', bolo: 'BOLO' };
      const lines = punishments.map(p => {
        const statusNote = p.status === 'cleared' ? ' *(cleared)*' : p.status === 'pending' ? ' *(pending)*' : p.status === 'denied' ? ' *(denied)*' : '';
        const unix = Math.floor(p.timestamp.getTime() / 1000);
        return `**${typeLabels[p.type] || p.type}**${statusNote} — \`${p.punishmentId}\`\n` +
               `<t:${unix}:f> · Logged by ${p.loggedByUsername} · ${p.reason}`;
      });
      container.addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`**Punishment History (${punishments.length}${punishments.length === 15 ? '+' : ''})**\n\n${lines.join('\n\n')}`)
      );
    }

    return interaction.editReply({ components: [container], flags: MessageFlags.IsComponentsV2 });
  }
};
