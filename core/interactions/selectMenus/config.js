// Select menu handlers: /config menus.
// Moved verbatim out of index.js - each entry's body is exactly the code that
// used to sit inside its `if (...)` block. Returning (anything) stops further
// handling; falling off the end continues to the next handler, same as before.
const { CONTINUE } = require('../dispatch');
const { ActionRowBuilder, ContainerBuilder, MessageFlags, ModalBuilder, SeparatorBuilder, SeparatorSpacingSize, StringSelectMenuBuilder, TextDisplayBuilder, TextInputBuilder, TextInputStyle, getGuildConfig } = require('../../shared');


module.exports = [
  // /config main menu -> routes to the right sub-menu. Everything from
  // here down is ephemeral and only ever visible to the person who ran
  // /config, so there's no need for a per-user ownership check the way
  // ticket panel selects (posted publicly) need one.
  {
    match: (interaction) => interaction.customId === 'config_main_menu',
    async handle(interaction) {
      try {
        const { ROLE_TIERS, CHANNEL_KEYS, SETTINGS_KEYS, ROLE_SETTINGS_KEYS } = require('../../../commands/config');
        const choice = interaction.values[0];

        if (choice === 'roles') {
          const select = new StringSelectMenuBuilder()
            .setCustomId('config_roles_tier')
            .setPlaceholder('Which permission tier?')
            .addOptions(ROLE_TIERS.map(t => ({ label: t.name.slice(0, 100), value: t.value })));
          return interaction.update({
            content: 'Pick a tier, then select every role that should have it (this replaces the full list for that tier).',
            components: [new ActionRowBuilder().addComponents(select)]
          });
        }

        if (choice === 'channels') {
          const select = new StringSelectMenuBuilder()
            .setCustomId('config_channels_key')
            .setPlaceholder('Which channel?')
            .addOptions(CHANNEL_KEYS.map(c => ({ label: c.name.slice(0, 100), value: c.value })));
          return interaction.update({
            content: 'Pick which channel to set.',
            components: [new ActionRowBuilder().addComponents(select)]
          });
        }

        if (choice === 'settings') {
          const options = [
            ...SETTINGS_KEYS.map(s => ({ label: s.name, value: `text:${s.value}`, description: s.secret ? 'Opens a private form' : undefined })),
            ...ROLE_SETTINGS_KEYS.map(s => ({ label: s.name, value: `role:${s.value}` }))
          ];
          const select = new StringSelectMenuBuilder()
            .setCustomId('config_settings_key')
            .setPlaceholder('Which setting?')
            .addOptions(options);
          return interaction.update({
            content: 'Pick a setting to change.',
            components: [new ActionRowBuilder().addComponents(select)]
          });
        }

        if (choice === 'templates') {
          const { TEMPLATE_DEFINITIONS } = require('../../../utils/templates');
          const options = Object.entries(TEMPLATE_DEFINITIONS).map(([key, def]) => ({
            label: def.label,
            description: def.description?.slice(0, 100),
            value: key
          }));
          if (!options.length) {
            return interaction.update({ content: 'No editable templates are defined yet.', components: [] });
          }
          const select = new StringSelectMenuBuilder()
            .setCustomId('config_templates_select')
            .setPlaceholder('Choose what to edit...')
            .addOptions(options);
          return interaction.update({
            content: 'Choose which message to edit:',
            components: [new ActionRowBuilder().addComponents(select)]
          });
        }

        if (choice === 'view') {
          const { getGuildConfig } = require('../../../utils/guildConfig');
          const config = await getGuildConfig(interaction.guild.id);

          const roleLines = ROLE_TIERS.map(t => {
            const ids = config.roles?.[t.value] || [];
            return `**${t.name}**\n${ids.length ? ids.map(id => `<@&${id}>`).join(', ') : '*(none configured)*'}`;
          }).join('\n\n');
          const channelLines = CHANNEL_KEYS.map(c => {
            const id = config.channels?.[c.value];
            return `**${c.name}:** ${id ? `<#${id}>` : '*(not set)*'}`;
          }).join('\n');
          const settingsLines = SETTINGS_KEYS.map(s => {
            const value = config.settings?.[s.value];
            if (!value) return `**${s.name}:** *(not set)*`;
            return `**${s.name}:** ${s.secret ? `\`Configured (...${String(value).slice(-4)})\`` : value}`;
          }).join('\n');
          const roleSettingsLines = ROLE_SETTINGS_KEYS.map(s => {
            const id = config.settings?.[s.value];
            return `**${s.name}:** ${id ? `<@&${id}>` : '*(not set)*'}`;
          }).join('\n');

          const container = new ContainerBuilder()
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(`# <:document:1515840428996562946> Bot Configuration - ${interaction.guild.name}`))
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Role Tiers\n${roleLines}`))
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Channels\n${channelLines}`))
            .addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true))
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(`### Settings\n${settingsLines}\n${roleSettingsLines}`));

          return interaction.update({ content: null, components: [container], flags: MessageFlags.IsComponentsV2 });
        }
      } catch (err) {
        console.error('[Config] main menu routing fault:', err);
        return interaction.reply({ content: 'Something went wrong - run `/config` again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Roles: tier chosen -> show a multi-select role menu, pre-filled with
  // whatever's currently configured for that tier.
  {
    match: (interaction) => interaction.customId === 'config_roles_tier',
    async handle(interaction) {
      try {
        const { RoleSelectMenuBuilder } = require('discord.js');
        const { getRoleTier } = require('../../../utils/guildConfig');
        const { TIER_LABELS } = require('../../../commands/config');
        const tier = interaction.values[0];
        const current = await getRoleTier(interaction.guild.id, tier);

        const select = new RoleSelectMenuBuilder()
          .setCustomId(`config_roles_apply:${tier}`)
          .setPlaceholder('Select every role for this tier')
          .setMinValues(0)
          .setMaxValues(25);
        if (current.length) select.setDefaultRoles(current.slice(0, 25));

        return interaction.update({
          content: `**${TIER_LABELS[tier]}** - select every role that should have this. Submitting replaces the full list (deselect all to clear it).`,
          components: [new ActionRowBuilder().addComponents(select)]
        });
      } catch (err) {
        console.error('[Config] roles tier fault:', err);
        return interaction.reply({ content: 'Something went wrong - run `/config` again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('config_roles_apply:'),
    async handle(interaction) {
      try {
        const { setRoleTier } = require('../../../utils/guildConfig');
        const { TIER_LABELS } = require('../../../commands/config');
        const tier = interaction.customId.replace('config_roles_apply:', '');
        const roleIds = interaction.values; // role select menus give IDs directly
        await setRoleTier(interaction.guild.id, tier, roleIds, interaction.user.id);
        return interaction.update({
          content: `<a:checkmark:1482036290022015014> **${TIER_LABELS[tier]}** updated (${roleIds.length} role${roleIds.length === 1 ? '' : 's'}). Takes effect within a minute (permission cache TTL). Run \`/config\` again for anything else.`,
          components: []
        });
      } catch (err) {
        console.error('[Config] roles apply fault:', err);
        return interaction.reply({ content: 'Something went wrong saving that - try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Channels: key chosen -> show a single-select channel menu, pre-filled
  // with the current value if set. Min 0 lets deselecting act as "clear".
  {
    match: (interaction) => interaction.customId === 'config_channels_key',
    async handle(interaction) {
      try {
        const { ChannelSelectMenuBuilder } = require('discord.js');
        const { getChannelId } = require('../../../utils/guildConfig');
        const { CHANNEL_LABELS } = require('../../../commands/config');
        const key = interaction.values[0];
        const current = await getChannelId(interaction.guild.id, key);

        const select = new ChannelSelectMenuBuilder()
          .setCustomId(`config_channels_apply:${key}`)
          .setPlaceholder('Select a channel')
          .setMinValues(0)
          .setMaxValues(1);
        if (current) select.setDefaultChannels([current]);

        return interaction.update({
          content: `**${CHANNEL_LABELS[key]}** - pick a channel (submit with none selected to clear it).`,
          components: [new ActionRowBuilder().addComponents(select)]
        });
      } catch (err) {
        console.error('[Config] channels key fault:', err);
        return interaction.reply({ content: 'Something went wrong - run `/config` again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('config_channels_apply:'),
    async handle(interaction) {
      try {
        const { setChannel } = require('../../../utils/guildConfig');
        const { CHANNEL_LABELS } = require('../../../commands/config');
        const key = interaction.customId.replace('config_channels_apply:', '');
        const channelId = interaction.values[0] || null;
        await setChannel(interaction.guild.id, key, channelId, interaction.user.id);
        return interaction.update({
          content: channelId
            ? `<a:checkmark:1482036290022015014> **${CHANNEL_LABELS[key]}** set to <#${channelId}>. Run \`/config\` again for anything else.`
            : `<a:checkmark:1482036290022015014> **${CHANNEL_LABELS[key]}** cleared. Run \`/config\` again for anything else.`,
          components: []
        });
      } catch (err) {
        console.error('[Config] channels apply fault:', err);
        return interaction.reply({ content: 'Something went wrong saving that - try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Settings: key chosen -> either pop a modal (text/secret settings) or
  // show a single-select role menu (role settings), depending on the
  // "text:"/"role:" prefix set when the options were built.
  {
    match: (interaction) => interaction.customId === 'config_settings_key',
    async handle(interaction) {
      try {
        const [kind, key] = interaction.values[0].split(':');
        const { SETTINGS_KEYS, ROLE_SETTINGS_LABELS } = require('../../../commands/config');

        if (kind === 'text') {
          const def = SETTINGS_KEYS.find(s => s.value === key);
          if (!def) return interaction.reply({ content: 'Unknown setting.', flags: MessageFlags.Ephemeral });

          const { getGuildConfig } = require('../../../utils/guildConfig');
          const config = await getGuildConfig(interaction.guild.id);
          const currentValue = config.settings?.[key];

          const modal = new ModalBuilder()
            .setCustomId(`config_settings_modal_${key}`)
            .setTitle(`Set: ${def.name}`.slice(0, 45));
          const input = new TextInputBuilder()
            .setCustomId('value')
            .setLabel(def.hint.slice(0, 45))
            .setStyle(TextInputStyle.Short)
            .setRequired(true)
            .setMaxLength(300);
          // Don't pre-fill secrets - see commands/config.js's SETTINGS_KEYS
          // comment for why (rotating a key shouldn't surface the old one).
          if (!def.secret && currentValue) input.setValue(String(currentValue).slice(0, 300));
          modal.addComponents(new ActionRowBuilder().addComponents(input));
          return interaction.showModal(modal);
        }

        if (kind === 'role') {
          const { RoleSelectMenuBuilder } = require('discord.js');
          const { getGuildConfig } = require('../../../utils/guildConfig');
          const config = await getGuildConfig(interaction.guild.id);
          const current = config.settings?.[key];

          const select = new RoleSelectMenuBuilder()
            .setCustomId(`config_settings_roleapply:${key}`)
            .setPlaceholder('Select a role')
            .setMinValues(0)
            .setMaxValues(1);
          if (current) select.setDefaultRoles([current]);

          return interaction.update({
            content: `**${ROLE_SETTINGS_LABELS[key]}** - pick a role (submit with none selected to clear it).`,
            components: [new ActionRowBuilder().addComponents(select)]
          });
        }
      } catch (err) {
        console.error('[Config] settings key fault:', err);
        return interaction.reply({ content: 'Something went wrong - run `/config` again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  {
    match: (interaction) => interaction.customId.startsWith('config_settings_roleapply:'),
    async handle(interaction) {
      try {
        const { setSetting } = require('../../../utils/guildConfig');
        const { ROLE_SETTINGS_LABELS } = require('../../../commands/config');
        const key = interaction.customId.replace('config_settings_roleapply:', '');
        const roleId = interaction.values[0] || null;
        await setSetting(interaction.guild.id, key, roleId, interaction.user.id);
        return interaction.update({
          content: roleId
            ? `<a:checkmark:1482036290022015014> **${ROLE_SETTINGS_LABELS[key]}** set to <@&${roleId}>. Run \`/config\` again for anything else.`
            : `<a:checkmark:1482036290022015014> **${ROLE_SETTINGS_LABELS[key]}** cleared. Run \`/config\` again for anything else.`,
          components: []
        });
      } catch (err) {
        console.error('[Config] settings role apply fault:', err);
        return interaction.reply({ content: 'Something went wrong saving that - try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
  // Templates: template chosen -> pops the pre-filled modal.
  {
    match: (interaction) => interaction.customId === 'config_templates_select',
    async handle(interaction) {
      try {
        const { TEMPLATE_DEFINITIONS } = require('../../../utils/templates');
        const { getTemplate } = require('../../../utils/guildConfig');
        const templateKey = interaction.values[0];
        const def = TEMPLATE_DEFINITIONS[templateKey];
        if (!def) {
          return interaction.reply({ content: 'Unknown template.', flags: MessageFlags.Ephemeral });
        }

        const current = await getTemplate(interaction.guild.id, templateKey);

        const modal = new ModalBuilder()
          .setCustomId(`config_template_modal_${templateKey}`)
          .setTitle(`Edit: ${def.label}`.slice(0, 45));

        for (const field of def.fields) {
          const input = new TextInputBuilder()
            .setCustomId(field.key)
            .setLabel(field.label.slice(0, 45))
            .setStyle(field.style === 'Paragraph' ? TextInputStyle.Paragraph : TextInputStyle.Short)
            .setRequired(false)
            .setMaxLength(field.maxLength || 500)
            .setValue(String(current[field.key] || '').slice(0, field.maxLength || 500));
          modal.addComponents(new ActionRowBuilder().addComponents(input));
        }

        return interaction.showModal(modal);
      } catch (err) {
        console.error('[Config] Failed to show template modal:', err);
        return interaction.reply({ content: 'Something went wrong opening that form - try again.', flags: MessageFlags.Ephemeral }).catch(() => null);
      }
      return CONTINUE;
    }
  },
];