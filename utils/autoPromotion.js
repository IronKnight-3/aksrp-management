// Automatic quota-based promotions.
//
// Rule (per spec): each week, a staff member who met their shift quota
// moves one step closer to an automatic promotion —
//   - Below the High Rank Role (Administration Team and Moderation Team,
//     plus Trainee): 1 week of met quota is enough.
//   - At or above the High Rank Role (Internal Affairs Team, Management
//     Team, Ownership/Directive Team): 2 CONSECUTIVE weeks are required.
// A missed week resets the streak to 0; an approved-LOA week is skipped
// entirely (neither builds nor breaks the streak).
//
// This promotes ONE step up the ladder per eligible week — within a team
// when there's room left in it, or across into the next team's
// entry-level rank once someone hits the top of their current ladder (e.g.
// Head Moderator -> Junior Administrator). See utils/ranks.js's
// getAutoPromotionTarget for the exact rules; the one rank this never
// reaches automatically, no matter what, is Owners.
//
// Called once per (guild, week) from index.js's existing weekly shift
// quota summary sweep, in chronological order — see that call site for why
// order matters here (the summary loop's own backfill walks newest-week
// first, which would silently corrupt consecutive-week counts if streaks
// were updated in that same order).
//
// Eligibility note: this is only ever called with members drawn from
// shifts.SHIFT_ELIGIBLE_ROLE_ID (see index.js's weekly summary loop), which
// is the same role ID as ranks.PROMOTABLE_STAFF_ROLE_ID that /promote
// requires a target to hold. So the "only promotable staff role holders
// can be promoted" rule is already satisfied here by construction — not
// re-checked in this file, but not a coincidence either.

const StaffQuotaStreak = require('../models/StaffQuotaStreak');
const { getMemberRank, getAutoPromotionTarget, HIGH_RANK_THRESHOLD_INDEX } = require('./ranks');
const { applyPromotion } = require('./promotions');

/**
 * @param {import('discord.js').Guild} guild
 * @param {string} weekKey - the ISO Monday date this batch of results is for
 * @param {Array<{member: import('discord.js').GuildMember, onLOA: boolean, totalMs?: number, metQuota?: boolean}>} memberResults
 * @param {import('discord.js').ClientUser} botUser - credited as the promoter on automatic promotions
 */
async function processWeek(guild, weekKey, memberResults, botUser) {
  for (const result of memberResults) {
    if (result.onLOA) continue; // paused this week — doesn't build or break the streak

    const { member, metQuota } = result;

    try {
      let streakDoc = await StaffQuotaStreak.findOne({ guildId: guild.id, discordId: member.id });
      if (!streakDoc) {
        streakDoc = new StaffQuotaStreak({ guildId: guild.id, discordId: member.id, streak: 0, lastWeekKey: null });
      }

      // Defensive — the caller should only ever pass a week once, but this
      // makes a duplicate pass over the same week a safe no-op instead of
      // double-incrementing someone's streak.
      if (streakDoc.lastWeekKey === weekKey) continue;

      streakDoc.streak = metQuota ? streakDoc.streak + 1 : 0;
      streakDoc.lastWeekKey = weekKey;

      const currentRank = getMemberRank(member);
      const requiredStreak = (currentRank && currentRank.index <= HIGH_RANK_THRESHOLD_INDEX) ? 2 : 1;
      const nextRank = getAutoPromotionTarget(currentRank);

      if (nextRank && streakDoc.streak >= requiredStreak) {
        const outcome = await applyPromotion(guild, member, nextRank, {
          promotedById: botUser.id,
          reason: `Automatic promotion — met shift quota for ${streakDoc.streak} consecutive week${streakDoc.streak === 1 ? '' : 's'}.`,
          cooldownOverridden: false
        });

        if (outcome.ok) {
          console.log(`[Auto-Promotion] ${member.id} -> ${nextRank.name} (week ${weekKey})`);
          streakDoc.streak = 0; // must build the streak again for the next automatic step
        } else {
          console.error(`[Auto-Promotion] Failed for ${member.id} -> ${nextRank.name}: ${outcome.error}`);
        }
      }

      await streakDoc.save();
    } catch (err) {
      console.error(`[Auto-Promotion] Fault processing ${member.id} for week ${weekKey}:`, err);
    }
  }
}

module.exports = { processWeek };
