# Washington DC Management bot package

This is the complete project package. `index.js`, `package.json`, and `.env` are located in this folder's root.

## Run locally

1. Install Node.js 20 LTS.
2. Open a terminal in this folder.
3. Run `npm install` once.
4. Run `npm run deploy` to register updated slash commands.
5. Run `npm start` to start the bot.

For Wispbyte, upload the contents of this folder so `index.js` is at `/home/container/index.js`. Keep the included `.env` in the same root folder and do not post it publicly.

## Staff training

- `/training announce` is restricted to the Staff Training Team. It requires at least 30 players in ER:LC, accepts a trainee capacity and start delay, and posts the capped Attend panel in the training notices channel.
- `/training result` records Driving, SPaG, Modcall handling, Professionalism, trainer notes, and pass/fail. Passing removes the trainee role and assigns the configured staff roles; results are posted and sent to the trainee by DM.
- `/training request` is restricted to trainees, requires an active Session Management startup, and has a one-hour per-member cooldown.
- `/training cancel` cancels the trainer's open announcement, notifies registered trainees by DM, and posts a cancellation notice.

## Weekly quotas

Staff must complete two hours of shift time each week. Staff Training Team members have an additional requirement of one hosted training per week. An approved LOA exempts a member from automatic shift and training quota infractions for any overlapping week.

Missed weekly quota infractions progress from verbal warning, to Warning 1, Warning 2, and then strikes. Strike escalations that reach termination are sent to the Management approval channel; the bot never applies an automatic termination without approval. A person issuing a termination with the Management Team role (or the server owner) can apply it directly.

## Applications

- `-applicationpanel` posts the application panel in channel `1573729808183992410`.
- Applicants choose Staff, Discord Staff, or Partnership Manager from the panel and complete the questions in DMs.
- New submissions are sent to channel `1573724988719235082`. High Rank or higher can pass or fail them; failing requires a reason. The existing application result format and role assignments are used through the review buttons.
- The panel's “Open Ticket with Applicant” action opens a High Rank ticket, claims it for the reviewer, and prevents the applicant from closing it.
- If `GROQ_API_KEY` is configured, Groq screens for clear trolling or low-effort answers and forwards suspected racism to AutoMod. Only very high-confidence low-effort/troll results are auto-declined. Unavailable or uncertain screening goes to staff review.

## ER:LC and partnerships

ER:LC kill logs are sent to channel 1459609025552580746.
ER:LC Quick Join buttons open the Roblox deep link configured in `utils/erlc.js`. Punishment cases are logged in channel 1459609025783136389; the PRC command webhook is read from 1459609025552580750.
ER:LC `:log punish` is processed from the PRC CommandLogs API poll (about every 15 seconds); targets can be Roblox usernames, unique online prefixes, or numeric Roblox IDs. Logged kicks and bans are applied through the PRC API; warnings PM the player and the staff member who logged them.
Three active warnings trigger a pre-kick PM, then an automatic kick. Rejoining within 30 minutes of a logged kick triggers an automatic ban.
In-game shift commands are `:log shift start`, `:log shift pause`, `:log shift end`, and `:log shift time`. The bot PMs the staff member with the result and tracks on-duty time through CommandLogs polling.

`/partner create` posts the public listing without a termination control and creates a separate management log in channel 1573459585212096625. The log links to the public message and its termination button opens a required-reason form; the representative receives the termination reason by Discord DM.
