const { MessageFlags, ContainerBuilder, TextDisplayBuilder } = require('discord.js');

// ─────────────────────────────────────────────────────────────────────────
// PROJECT RULE: The Discord server owner bypasses every role/permission
// gate in this bot, everywhere, no exceptions. Every permission check in
// this codebase follows the pattern:
//
//   if (!interaction.member.roles.cache.has(ROLE_ID) && interaction.user.id !== interaction.guild.ownerId) {
//     return denyMissingRole(interaction, ROLE_ID);
//   }
//
// or, for boolean-variable-style checks:
//
//   const hasRole = interaction.member.roles.cache.has(ROLE_ID) || interaction.user.id === interaction.guild.ownerId;
//
// This applies to role checks, Administrator-permission checks, and
// position/hierarchy ("and above") checks alike. When adding a NEW
// permission-gated command or button handler, always include this bypass —
// don't rely on the owner already having the right role, since role setup
// can drift or be misconfigured.
//
// Deliberately EXCLUDED from this rule (these are not command-permission
// gates on the invoker, so a bypass there wouldn't make sense):
//   - Checks on a *target* member's roles (e.g. "does the person being
//     unbanned already have this role") — business logic, not a gate.
//   - The bot's own hierarchy checks (e.g. "can the bot actually assign
//     this role given Discord's role-position rules") — bypassing this
//     would just cause a Discord API failure, not grant access.
//   - utils/rankSync.js's hasRoleOrHigher — this determines the ER:LC
//     in-game rank someone *should* have based on Discord roles; bypassing
//     it would incorrectly grant the owner in-game :admin regardless of
//     their actual configured role.
// ─────────────────────────────────────────────────────────────────────────

/**
 * Sends the standard ephemeral Components V2 "missing permission" reply used
 * across every command. Always the same layout, so staff immediately
 * recognize it and know exactly what role they're missing.
 *
 * @param {import('discord.js').Interaction} interaction
 * @param {string|string[]} roleIds - the minimum required role id, or a list
 *   of role ids where holding ANY one of them is sufficient.
 * @param {string} [note] - optional extra line, e.g. "or the Administrator permission".
 */
async function denyMissingRole(interaction, roleIds, note) {
  const ids = Array.isArray(roleIds) ? roleIds.filter(Boolean) : [roleIds].filter(Boolean);
  const mentionList = ids.length > 0
    ? ids.map(id => `<@&${id}>`).join(ids.length > 1 ? ' **or** ' : '')
    : '*(no role configured)*';

  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <a:xmark:1482372774684000306> Missing Permissions\n` +
        `You need at least the following role to use this command:\n` +
        `> ${mentionList}` +
        (note ? `\n-# ${note}` : '')
      )
    );

  const payload = {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] }
  };

  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply(payload);
    }
    return await interaction.reply(payload);
  } catch (err) {
    console.error('Failed to send missing-permission reply:', err);
    return null;
  }
}

/**
 * Same as denyMissingRole, but for gates based on a raw Discord permission
 * flag (e.g. ManageChannels) rather than a specific role id.
 *
 * @param {import('discord.js').Interaction} interaction
 * @param {string} permissionLabel - human-readable permission name, e.g. "Manage Channels".
 */
async function denyMissingPermission(interaction, permissionLabel) {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <a:xmark:1482372774684000306> Missing Permissions\n` +
        `You need the **${permissionLabel}** permission (or a role that grants it) to use this command.`
      )
    );

  const payload = {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] }
  };

  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply(payload);
    }
    return await interaction.reply(payload);
  } catch (err) {
    console.error('Failed to send missing-permission reply:', err);
    return null;
  }
}

/**
 * Same visual style as the two above, for commands gated to a single
 * hardcoded owner ID rather than any role at all.
 *
 * @param {import('discord.js').Interaction} interaction
 */
async function denyNotOwner(interaction) {
  const container = new ContainerBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `### <a:xmark:1482372774684000306> Missing Permissions\n` +
        `This command is restricted to the bot owner.`
      )
    );

  const payload = {
    components: [container],
    flags: MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral,
    allowedMentions: { parse: [] }
  };

  try {
    if (interaction.deferred || interaction.replied) {
      return await interaction.editReply(payload);
    }
    return await interaction.reply(payload);
  } catch (err) {
    console.error('Failed to send missing-permission reply:', err);
    return null;
  }
}

/**
 * Full check-and-deny for the new per-guild configurable role tiers (see
 * utils/guildConfig.js). Returns true if the member is allowed to
 * proceed; sends the standard missing-permission reply and returns false
 * otherwise. Centralizes this pattern so every migrated command does the
 * same thing rather than re-implementing the check-then-deny dance.
 *
 * @param {import('discord.js').Interaction} interaction
 * @param {'moderationRoles'|'highModRoles'|'erlcStaffRoles'|'erlcSeniorStaffRoles'} tier
 */
async function requireConfiguredRole(interaction, tier) {
  const { memberHasTier, getRoleTier } = require('./guildConfig');
  const allowed = await memberHasTier(interaction.member, tier);
  if (allowed) return true;
  const roleIds = await getRoleTier(interaction.guild.id, tier);
  await denyMissingRole(interaction, roleIds, roleIds.length ? undefined : 'No role has been configured for this yet — a server admin needs to run /config role-add.');
  return false;
}

module.exports = { denyMissingRole, denyMissingPermission, denyNotOwner, requireConfiguredRole };
