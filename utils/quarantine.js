const mongoose = require('mongoose');
const { getGuildConfig } = require('./guildConfig');

// Quarantine role and bypass role are now per-guild via /config
// (settings.quarantineRoleId / settings.quarantineBypassRoleId) instead
// of hardcoded — this is the anti-nuke module's own quarantine system
// (separate from, but functionally aligned with, utils/automod.js's
// hate-speech/NSFW quarantine and utils/quarantineEnforcer.js's channel
// lockdown — all three read the same settings.quarantineRoleId now, so
// configuring it once in /config covers all three).

// MongoDB Schema to map out stored roles
const quarantineSchema = new mongoose.Schema({
  userId: { type: String, required: true },
  guildId: { type: String, required: true },
  oldRoles: { type: [String], default: [] }
});

const Quarantine = mongoose.models.Quarantine || mongoose.model('Quarantine', quarantineSchema);

/**
 * Saves old roles to MongoDB and applies the quarantine role
 */
async function quarantineMember(targetMember, reason) {
  try {
    const config = await getGuildConfig(targetMember.guild.id);
    const quarantineRoleId = config.settings?.quarantineRoleId;
    const bypassRoleId = config.settings?.quarantineBypassRoleId;

    if (!quarantineRoleId) {
      console.log(`Quarantine skipped for ${targetMember.user.tag}: no quarantine role configured for this server (run /config settings-set).`);
      return false;
    }

    // IMMUNITY CHECK: If they have the configured bypass role, block execution immediately
    if (bypassRoleId && targetMember.roles.cache.has(bypassRoleId)) {
      console.log(`Action Blocked: Cannot quarantine ${targetMember.user.tag} due to immunity.`);
      return false;
    }

    // Filter out the @everyone role and the quarantine role itself from the save array
    const rolesToSave = targetMember.roles.cache
      .filter(role => role.id !== targetMember.guild.id && role.id !== quarantineRoleId)
      .map(role => role.id);

    // Write snapshot directly to MongoDB cluster
    await Quarantine.findOneAndUpdate(
      { userId: targetMember.id, guildId: targetMember.guild.id },
      { oldRoles: rolesToSave },
      { upsert: true, new: true }
    );

    // Strip previous roles and forcefully apply only the quarantine role
    await targetMember.roles.set([quarantineRoleId], reason);
    return true;
  } catch (error) {
    console.error('Error in quarantineMember database routine:', error);
    return false;
  }
}

/**
 * Restores previous roles stored in MongoDB and cleans up the database
 */
async function removeQuarantine(targetMember, reason) {
  try {
    const config = await getGuildConfig(targetMember.guild.id);
    const quarantineRoleId = config.settings?.quarantineRoleId;

    // Pull the role snapshot from MongoDB
    const savedData = await Quarantine.findOne({
      userId: targetMember.id,
      guildId: targetMember.guild.id
    });

    if (!savedData || !savedData.oldRoles.length) {
      // Fallback: If no database entry exists, just manually strip the quarantine role safely
      if (quarantineRoleId) {
        await targetMember.roles.remove(quarantineRoleId, reason).catch(() => null);
      }
      return true;
    }

    // Reapply their exact original roles (this automatically knocks off the quarantine role)
    await targetMember.roles.set(savedData.oldRoles, reason);

    // Delete the database profile entry to keep your cluster storage optimized
    await Quarantine.deleteOne({
      userId: targetMember.id,
      guildId: targetMember.guild.id
    });

    return true;
  } catch (error) {
    console.error('Error in removeQuarantine database routine:', error);
    return false;
  }
}

module.exports = {
  quarantineMember,
  removeQuarantine
};
