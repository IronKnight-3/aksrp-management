# Staff Promotion & Infraction System

_Last updated: 2026-11-20_

| Part | Status |
| --- | --- |
| Rank ladder (26 ranks, 5 teams) | **Built** — `utils/ranks.js` |
| Manual promotions (`/promote`) | **Built** — `commands/promote.js` |
| Promotion history / void (`/promotion manage`) | **Built** — `commands/promotion.js` |
| Automatic quota-based promotions | **Built** — `utils/autoPromotion.js` |
| Infractions (`/infract`, `/infraction`) | **Built** — `utils/infractions.js` |

---

## Promotions (built — reference)

- **Rank ladder** lives in `utils/ranks.js` (`RANKS`, ordered most senior →
  least senior; a **lower `index` = more senior**). Teams: Ownership/Directive,
  Management, Internal Affairs, Administration, Moderation. Each team has a
  team-tag role plus its individual ranks. It deliberately does **not** use
  Discord's live role position, so dragging roles around in Server Settings
  can't break promotion logic.
- **`/promote`** — gated to the Management Team role or anything more senior
  (`PROMOTE_COMMAND_GATE_INDEX`, guild owner bypass). Targets must hold the
  promotable staff role. A promoter can never hand out a rank above their own
  level. Only the physical server owner can grant the `Owners` rank.
- **7-day cooldown** between promotions for people at/above Trial Internal
  Affairs (`HIGH_RANK_THRESHOLD_INDEX`); only Ownership/Directive Team and
  above can push through it (recorded as `cooldownOverridden`).
- **High Rank badge role** is added/removed automatically as someone crosses
  the Trial Internal Affairs line.
- **Announcements** always post to `PROMOTION_CHANNEL_ID`
  (`utils/promotions.js`), wherever the command was run.
- **`/promotion manage`** shows a member's recent promotion history and lets
  authorised staff void a promotion (reverts roles, cleans up the
  announcement) — `voidPromotion` in `utils/promotions.js`.
- **Automatic promotions** — checked in the weekly shift quota sweep
  (`core/timers.js` → `utils/autoPromotion.js`). One step up per eligible
  week; below the High Rank line 1 met-quota week is enough, at/above it 2
  consecutive weeks. Missed week resets the streak; approved-LOA weeks are
  skipped. Never reaches Ownership/Directive ranks on its own.
- Data: `models/Promotion.js` (one document per promotion).

> Note: the original plan said promotions would be "manual only". That is no
> longer true — automatic quota promotions were added on top of manual ones.

---

## Infractions (built)

Commands: `/infract`, `/infraction view | case | void | lift`.
Code: `utils/infractions.js` (all the rules), `commands/infract.js`,
`commands/infraction.js`, `core/interactions/{modals,buttons}/infractions.js`,
`core/infractionSweep.js`. Data: `models/StaffInfraction.js`,
`models/StaffBlacklist.js`, `models/InfractionCounter.js`.

**Who:** anyone with the High Rank role (or higher) can issue, void and lift.
Nobody can infract someone above their own team rank (same idea as
promotions; the same team is allowed), themselves, bots, or the server
owner. Staff can always view their own record.

**Flow:** `/infract member type evidence` (evidence picture is required) ->
a form for the details -> the bot issues the case, announces it in
`INFRACTION_CHANNEL_ID`, DMs the person, and logs it in
`INFRACTION_LOG_CHANNEL_ID` with the spoilered evidence, a link to the
announcement and a **Void infraction** button. Evidence is re-uploaded into
the log (Discord's own links expire) and is never shown publicly.

| Type | Rule |
| --- | --- |
| Warning | Max 2 active. A 3rd is refused. |
| Strike | 1-2 logged. 3rd = automatic 3-day suspension, 4th = 5-day suspension, 5th = automatic termination (no blacklist). |
| Suspension | Form asks for the length (`3d`, `12h`, `1w`; 1 hour - 30 days). Staff roles + in-game permissions removed; handed back automatically (and the person is DMed) when it ends. |
| Investigation | Staff roles + in-game permissions removed until lifted. A private Management Support ticket is opened for the person and the issuer; the person can talk but cannot close/approve-close it, and it never auto-closes. |
| Termination | Roles + in-game permissions removed, active shift / LOA / quota streak cleared. Form asks whether to blacklist: adds the blacklist role and application review buttons refuse to pass them (deny still works). Asks for confirmation first. |

Details worth knowing:
- **Nothing expires.** Warnings/strikes stay active until voided.
- **Roles removed** = the whole rank ladder + team tags, High Rank badge, the
  base staff role, on-duty/on-break roles and the application staff roles
  (`STAFF_ROLE_IDS` in `utils/infractions.js` — edit it there).
- **In-game permissions** are changed through rank sync (`syncMember`), which
  needs the person to have a linked Roblox account. If they don't, the log says
  so and it must be done by hand.
- **Overlapping cases:** staff roles only come back once *no* active
  suspension/investigation/termination still holds them; otherwise the saved
  roles are handed to the next active case.
- **Void** (button or `/infraction void`) strikes a case from the record and
  gives back whatever it took, including removing a blacklist. **Lift** ends an
  active suspension/investigation early without voiding it.
- Warnings and strikes do **not** block automatic quota promotions; people who
  are suspended/investigated/terminated have no staff role, so the quota sweep
  skips them anyway.
- Banner images use the same CDN links as the promotion cards; if they ever
  go blank, swap `TOP_BANNER_URL` / `BOTTOM_BANNER_URL` in `utils/infractions.js`.

Recurring bug #3 still applies if infractions ever touch channel overwrites:
batch `permissionOverwrites` via `.set()`, never loop `.edit()`.
