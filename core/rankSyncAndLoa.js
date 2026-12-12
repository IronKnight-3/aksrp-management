const { client, loa, mongoose, rankSync } = require('./shared');

// ── ER:LC rank sync — reactive on role change ───────────────────────────────
// Whenever a member's roles change, immediately re-check whether their
// desired in-game rank changed too, instead of waiting for the periodic
// full sweep below. A no-op for the vast majority of role updates (only
// fires the actual API calls when desiredRankForMember's result differs).
client.on('guildMemberUpdate', async (oldMember, newMember) => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    // No env-var gate here anymore — rankSync.syncMember() checks that
    // guild's own configured ER:LC key internally and no-ops gracefully
    // if it's not set, so this works correctly per-guild.

    const before = rankSync.desiredRankForMember(oldMember);
    const after = rankSync.desiredRankForMember(newMember);
    if (before === after) return;

    await rankSync.syncMember(newMember.guild, newMember);
  } catch (err) {
    console.error('Reactive rank sync fault:', err);
  }
});

// ── ER:LC rank sync — periodic full sweep ───────────────────────────────────
// Catches anything the reactive listener could miss (e.g. an in-game
// :admin/:mod done manually by an owner, bypassing Discord entirely) and
// handles the "remove staff perms from anyone without a matching role"
// cleanup requirement on an ongoing basis, not just reactively.
//
// Iterates every guild the bot is currently in — not just a single
// hardcoded GUILD_ID — since this bot runs across multiple servers, each
// syncing independently against their own configured ER:LC key.
// runFullSync() internally no-ops for any guild that hasn't configured a
// key yet, so this is safe to run unconditionally.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;

    for (const guild of client.guilds.cache.values()) {
      const result = await rankSync.runFullSync(guild).catch(err => {
        console.error(`[Rank Sync] Periodic sweep fault for ${guild.name}:`, err);
        return null;
      });
      if (result?.ok && (result.granted > 0 || result.revoked > 0 || result.failed > 0 || result.skippedOffline > 0 || result.skippedRateLimited > 0)) {
        console.log(`[Rank Sync] Periodic sweep (${guild.name}): granted ${result.granted}, revoked ${result.revoked}, failed ${result.failed}, skipped offline ${result.skippedOffline || 0}, skipped rate-limited ${result.skippedRateLimited || 0}, skipped (unlinked) ${result.skippedUnlinked}.`);
      }
    }
  } catch (e) {
    console.error('Periodic rank sync fault:', e);
  }
}, 900000); // every 15 minutes

// ── LOA expiry sweep ─────────────────────────────────────────────────────────
// Removes the LOA role (and sends a welcome-back DM) once an approved LOA's
// end date passes naturally — End Early already does this reactively, this
// just covers everyone who rides out their full requested duration.
setInterval(async () => {
  try {
    if (mongoose.connection.readyState !== 1) return;
    const guild = await client.guilds.fetch(process.env.GUILD_ID).catch(() => null);
    if (!guild) return;
    await loa.sweepExpiredLOAs(client, guild);
    await loa.remindEndingSoonLOAs(client, guild);
  } catch (e) {
    console.error('LOA expiry sweep fault:', e);
  }
}, 600000); // every 10 minutes
