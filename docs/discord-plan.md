# Discord plan — TFSFA community server

Status: **building v1** (2026-10-15). Owner decisions so far are marked ✅.

## Build progress (v1)
1. ✅ **Front door** (2026-10-15): `POST /discord/interactions` in `worker/src/discord/`: Ed25519 signature check
   (401 on bad/missing), PING→PONG, DMs turned away, Verified-role gate (`DISCORD_VERIFIED_ROLE_ID`; unset = open
   while YATA is broken), every command answers "coming soon" privately. Tests: `worker/test/discord.test.ts`.
2. ✅ **Player travel from roles** (2026-10-15, replaced a `/settings` command before it ever shipped):
   travel type + travel book come from roles picked in Discord Onboarding (`worker/src/discord/playerRoles.ts`).
   `/me` shows what the bot sees. Roles are read per command, never stored. Carry and fee dropped for now (owner).
   `npm run release` also applies D1 migrations before deploying (for future tables).
3. ✅ **Commands** (2026-10-15): `/restock <country> <item>` (item autocomplete, sold-out first), `/stock`,
   `/besttrips` (5% fee, per item), `/accuracy`, `/me`. Answers in `worker/src/discord/answers.ts`; data from the
   same route functions as the API, cached 60 s per isolate (`discord/data.ts`). Flight = table × 0.75 with a
   travel book (`BOOK_FACTOR`, owner: 25%). Times = TCT + Discord `<t:…>` tags (each reader's local time and a
   countdown; no time-zone roles needed). Feed down → friendly "unavailable" reply, autocomplete → empty list.
4. ✅ `npm run discord:register` (2026-10-15, `scripts/discord-register.ts`): PUTs `COMMANDS` to Discord. Bot token
   from the gitignored root `.env` (`DISCORD_BOT_TOKEN`); optional `DISCORD_GUILD_ID` = instant, server-only.
   Application ID 1560361445181628426. Invite: https://discord.com/oauth2/authorize?client_id=1560361445181628426&scope=bot+applications.commands&permissions=68624
5. ✅ **Daily limit + ⏰ Remind me** (2026-10-16, owner: build both before go-live; migration 0008).
   - Limit (`discord/usage.ts`): `DISCORD_DAILY_LIMIT` (20) counted requests per player per TCT day, reset
     00:00 TCT. Counted: `/restock`, `/stock`, `/besttrips`, Remind-me presses, and only when the answer
     worked. Free: `/me`, `/accuracy`, autocomplete. No limit for server admins or `DISCORD_UNLIMITED_ROLE_IDS`.
     Stored as HMAC(pepper, Discord id) + day + count; earlier days deleted daily at 00:05 TCT. Fails open.
     "N of 20 left" shown once 5 or fewer are left. **Paying for more: waiting on Torn staff** (owner asked).
   - Remind me (`discord/reminders.ts`, `discord/rest.ts`): button under a `/restock` "Leave at" answer (only
     when `DISCORD_BOT_TOKEN` is a Worker secret). Saves a reminder (max 3 waiting, one per shelf) and DMs at
     the START of the leave window with a fresh answer; if the restock moved later, the reminder moves instead.
     Own cron trigger `*/1 * * * *` (own CPU budget), ≤10 DMs/min, dropped if 15 min late or DMs are off.
     The raw Discord id is kept only until the DM is sent. Needs the bot invited with the `bot` scope.
   - Tests: `worker/test/discord-limits.test.ts`.
6. ⬜ Release via `npm run release`; private beta.
7. ✅ **Country channels** (2026-10-16, owner): in #🇯🇵-japan, `/restock` and `/stock` need no country: it comes from
   the channel NAME (`discord/channels.ts`: flag, name or alias like `uk`, `dubai`). `country` is now optional and
   `/restock` asks for `item` first; outside a country channel the item list covers every country and a pick
   carries its country (`jap:206`). No country at all → asks, not counted. `scripts/discord-channels.ts` creates
   the channels (`npm run discord:channels`). Re-run `npm run discord:register` after this change.
9. ✅ **Max wait abroad** (2026-11-17, owner: a command option, picked each time): optional `wait` (0/5/10/15/20 min)
   on `/restock` and `/besttrips`, the same aims the panel uses (`withWaitAim`, `prediction.aims`). Remind me keeps the
   wait: button id `remind:jap:206:<sec>:<wait>` (old 4-part ids = no wait), saved in `discord_reminders.max_wait_min`
   (migration 0009), used for the fresh DM answer. Re-run `npm run discord:register` and `npm run discord:channels`.
   Tests: `worker/test/discord-wait.test.ts`.
8. ⬜ Paid extra requests, once Torn staff answer (Xanax payments are the OK'd route; real money unconfirmed).

Note: `planFlight` and `nextReachableRestock` were already in `prediction-engine/src/flight.ts`; `bestTrips`,
profit and `FLIGHT_TABLE` (userscript) are pure and can be imported by the Worker as they are. Don't call
`setLearnedFlightTimes` on the Worker: it's module-level state and would leak between players.

### Connecting the real Discord app (owner)
1. Developer Portal → your app → General Information → copy **Public Key**.
2. `cd worker && npx wrangler secret put DISCORD_PUBLIC_KEY` (paste it), then `npx wrangler deploy`.
3. Portal → **Interactions Endpoint URL** = `https://tfsfa-api.flightadvisor.workers.dev/discord/interactions` → Save.
   Discord tests the signature check on save; it only saves if ours works.

## Goal
A TFSFA **community Discord server** that hundreds to thousands of Torn travel traders join, where a bot
tells each player **when to leave** for a restock based on their own flight details. It should stay **free to
run at the start** (well under the ~$100/month cap; ideally $0).

## Decisions
- ✅ **Community server** (players join our server). Not a bot that other servers add. This keeps it to
  one place to moderate, and keeps it under Discord's 100-server verification threshold.
- ✅ Players set their **own flight details** and the bot works out their personal leave time.
- ✅ Free to run at the start.
- Replaces the 2026-09-23 decision "NO Discord webhooks for players" (TODO.md) for this server only:
  shared role pings are in; per-player DMs are still out for v1 (see Alerts).

## Joining: verified via the YATA bot ✅ (owner, 2026-10-15)
New members are verified by the **YATA Discord bot**, which links their Discord account to their Torn account
and gives them a **Verified** role (and a "Name [id]" nickname, depending on YATA's settings).
- **Our bot only serves Verified members.** Discord sends the member's role ids with every slash command, so we
  check for the Verified role id (`DISCORD_VERIFIED_ROLE_ID`) at no extra cost: no Discord API call, no D1 read.
  Unverified → "Verify with the YATA bot in #verify first."
- Channels other than `#verify` / `#welcome` are hidden from unverified members (Discord channel permissions),
  which keeps out spam accounts and alts with no Torn account.
- We still **never ask for a Torn API key**: players give it to YATA, not us.
- **Nicknames are locked** ✅ (owner, 2026-10-15): members can't change them, so the only nickname is the
  "Name [id]" YATA sets at verification. That makes it a trusted Torn identity, and our bot can read the Torn id from
  it (sent with every command, no extra calls). Keep "Change Nickname" turned off for @everyone and every role,
  or this stops being true. Mods with "Manage Nicknames" can still change names, so only give that to trusted mods.
- **Risk: we depend on YATA.** If the YATA bot is down, new members can't get in (existing members are fine).
  Pin a "YATA verification is down, try later" note; mods can give the role by hand.
- Add to the YATA owner ask (blocker 1): permission to use their bot for verification in this server.

## Before any code: blockers
1. **Data permission.** Stock comes from **YATA** and **Prometheus**, approved for the userscript.
   Showing it to thousands on Discord is a new use, and Prometheus is itself a Discord bot (partly a competitor).
   ✅ **Cleared 2026-10-15:** both the YATA and Prometheus owners said OK to use their data in the Discord
   server/bot (owner's report). Still to confirm with YATA: using their bot to verify members here.
2. **Torn rules.** Re-read Torn's rules on Discord bots and on sharing data built from API data.
   The bot is informational only: it never travels, buys or sells, and needs no Torn API key in v1.
3. **Moderation plan.** Before opening to the public: server rules, Discord AutoMod, a FAQ channel,
   and 1–2 trusted mods. A solo owner can't hand-moderate 1,000+ people.

## What makes it worth joining
Other Torn travel Discords already show stock. Ours leads with **measured, scored predictions** and the
**"when to leave" maths**: land 1–5 min after the restock (`LANDING_WINDOW`), per-shelf landing aim, and a
public accuracy score. Every prediction says Beta / estimate / "cash on you abroad can be mugged".

## How it works (architecture)
- **Same Cloudflare Worker** as the userscript API, using Discord **HTTP interactions** (slash commands posted
  to `POST /discord/interactions`). No always-on gateway process, so no host to pay for.
  - Every request must pass Discord's **Ed25519 signature check** (`DISCORD_PUBLIC_KEY` secret) or get a 401.
  - Discord waits only **3 s** for an answer: anything slower uses a *deferred* reply plus a follow-up.
- **Same data and engine:** D1 + `prediction-engine`. Move these out of the userscript into `prediction-engine`
  so the bot and the userscript always agree:
  - `nextReachableRestock` (`userscript/src/ui/views.js`): the "too late, next chance at…" logic
  - `bestTrips` (`userscript/src/util/bestTrips.js`)
  - `planFlight` is already shared (`prediction-engine/src/flight.ts`).
- **Flight times:** fixed per country × travel type in Torn, so the bot needs nothing from the player's Torn account.

## Player travel: picked as roles ✅ (owner, 2026-10-15)
No `/settings` command (players get confused). Players pick roles with emoji in **Discord Onboarding**
(asked on join; changeable any time under **Channels & Roles**):
- "How do you fly?" (single choice): ✈️ Standard · 🛩️ Airstrip · 🛫 Private · 💼 Business → one role each
- "Do you have a travel book?": 📘 → Book role (~25% faster flights; without it leave times are wrong for book owners)

Why Onboarding and not emoji reactions: our bot is HTTP-only (free, no 24/7 process) and never sees
reactions. Onboarding is built into Discord and needs no bot. Discord sends each member's roles with every
command, so the bot reads them for free. Role ids go in `worker/wrangler.jsonc` (`DISCORD_ROLE_*`).
No travel role → Standard, and replies say where to pick. Two travel roles → the faster one.

**Nothing about players is stored** (no table, no `/forget` needed). Carry and fee are left out for now
(owner): profit is shown per item.

### Setting up the roles (owner)
1. Server Settings → Roles: create `Standard`, `Airstrip`, `Private`, `Business`, `Travel book`.
2. Server Settings → **Onboarding** → turn on → Questions:
   - "How do you fly?" → single answer; one answer per role, with an emoji each.
   - "Do you have a travel book?" → answer "Yes 📘" gives `Travel book`.
3. User Settings → Advanced → **Developer Mode** on. Then Roles → right-click each → **Copy Role ID**,
   and send the 5 ids (they go in `wrangler.jsonc`, not secret).

## Commands (v1)
| Command | Answer |
|---|---|
| `/me` | the travel type + travel book the bot sees from your roles |
| `/restock <country> <item>` | predicted restock, window, confidence, **your** leave-at time, landing chance, accuracy |
| `/stock <country>` | shelves now: qty, price, profit per item |
| `/besttrips` | top trips right now for your travel type (including sold-out items predicted to restock on landing) |
| `/accuracy` | live prediction scoreboard |

Personal answers are **ephemeral** (only the player sees them), so channels stay clean.

## Alerts: one message for everyone
Per-player DMs don't scale for free (Discord rate limits, cron CPU). Instead:
- Channels per area (e.g. `#japan`, `#mexico`, `#south-africa`) plus **opt-in roles** per hot shelf
  (e.g. "🇯🇵 Xanax"), picked in Discord's onboarding / a roles channel.
- When a watched shelf's leave window approaches, the bot posts **one message** that pings the role and lists
  the leave time for **every** travel type:
  > 🇯🇵 **Xanax restock ≈ 16:57 TCT** (MEDIUM)
  > Leave at → Standard 14:12 · Airstrip 15:04 · Private 15:20 · Business 16:12
- Post through a **channel webhook** (no bot session needed). Edit the message as the prediction moves
  instead of posting again.
- Start with a **short list** of shelves (Xanax ×4 countries + a few top-profit items), then grow.
- Per-player DMs: built in a limited form as ⏰ Remind me (2026-10-16): capped by the daily limit, 3 waiting per player, ≤10/min.

## Free-tier budget (rough, 1,000 active players)
| Resource | Free limit | Expected | Notes |
|---|---|---|---|
| Worker requests | 100k / day | ~20k (20 commands/player/day) | ✅ |
| D1 reads | 5M / day | fine with a 1–5 min shared cache (like `/api/predictions`) | ✅ |
| D1 writes | 100k / day (shared with the recorder, ≈35k) | ≤20k request counts (1 row each, WITHOUT ROWID) + a few per reminder | ⚠️ watch: first limit we would hit |
| Cron CPU | 10 ms / run | **already near the limit** | alerts need their own minute slot (`minute % 5 === 2` is free since payments were removed) |
| Discord | free | | ✅ |

If it outgrows this: Workers Paid is **$5/month**. Watch the admin dashboard and Cloudflare usage weekly
after launch.

## What can go wrong
- **Feeds down** (YATA outage): bot answers "data is stale since HH:MM" instead of guessing. Reuse the recorder
  health checks, plus a `#bot-status` channel the bot posts to.
- **Command spam:** cache shared answers; per-user cooldown (e.g. 1 `/besttrips` per 30 s).
- **Wrong prediction backlash:** Beta label, visible accuracy, and an "estimates can be wrong" line everywhere.
- **Signature check missed:** anyone could fake commands. Unit-test the 401 path.
- **Discord app secrets:** `DISCORD_PUBLIC_KEY` and the webhook URLs are Worker secrets, never in git.

## Releases
1. **v1 — commands:** travel roles + `/me`, `/restock`, `/stock`, `/besttrips`, `/accuracy`. Private beta
   with the faction.
2. **v2 — shared alerts:** role pings for a short shelf list, accuracy scorecard posted daily.
3. **Open to the public:** after moderation is in place; cross-link from the userscript and the GreasyFork page.
4. **Later, maybe:** supporter role / donations if costs appear; per-player DMs; Torn key linking.

## ⏸ Where we left off (2026-10-16)
**LIVE since v0.27.0 (2026-10-16):** Worker deployed with the bot, migration 0008 applied, both cron triggers
accepted, secrets DISCORD_PUBLIC_KEY + DISCORD_BOT_TOKEN set, Interactions Endpoint URL saved (set via API:
PATCH /applications/@me), 5 commands registered in the server, 🌍 Countries category + 11 channels created by
`npm run discord:channels`. App + bot renamed **FSA** by the owner (player messages say FSA; the API address
stays `tfsfa-api` on purpose, the userscript depends on it).

**Later on 2026-10-16:** bot re-invited with permissions=68624 (View Channels, Send, History, Manage Channels);
read-only **#📖-commands** guide posted; Hawaii uses 🇺🇸 in Discord (channel renamed #🇺🇸-hawaii; the userscript
keeps 🏝️). Bot shows **Online 24/7** via the `fsa-presence` service on the Pi (`presence/README.md`): cosmetic
only, 14 Torn-joke statuses, one per TCT day. Channels are visible to the **Verified** role only
(`1560309774397210654`); `DISCORD_VERIFIED_ROLE_ID` left empty on purpose (channel visibility already gates it,
and the check would lock out the owner/mods without the role). Flags show as letters ("jp") in channel names on
Windows: a Windows limit, phones/Macs show flags.

**Done by the owner, 2026-10-16:** Onboarding on (both questions, role ids checked against wrangler.jsonc via
GET /guilds/{id}/onboarding), DMs allowed, `/me` + `/restock` + ⏰ Remind-me DM tested OK, `#channels-roles`
text posted and pinned. Remaining: step 4 (optional) below.

**Owner, next (original list):**
1. Onboarding: default channels must be visible to @everyone (reported by users, not confirmed by Discord), so
   pick the public ones (#welcome, #verify, #rules, #general…, ≥7, 5 chat-able), NOT the Verified-only country
   channels. Questions, both **Pre-join**:
   - "How do you fly?" single-select, required: ✈️ Standard / 🛩️ Airstrip / 🛫 Private / 💼 Business → each its role
   - "Do you have a travel book?" not required: 📘 Yes → `Travel book` role
2. Server icon → Privacy Settings → allow Direct Messages (so Remind-me DMs reach you).
3. Test in #🇯🇵-japan: `/me`, then `/restock` → Xanax → ⏰ Remind me → wait for the DM.
4. Optional: untick Manage Channels on the bot's role; put mod role ids in `DISCORD_UNLIMITED_ROLE_IDS`.
5. Pin the `#channels-roles` text (below) and add: 20 requests a day (refill 00:00 TCT), /me and /accuracy free,
   ⏰ Remind me needs DMs on.

Notes: YATA flags the bot as "not officially verified by Torn": expected, bots can't link to Torn. HTTP-interactions bots never
connect to the gateway (that is why it is free); the green dot comes from the Pi presence service, so if the Pi
is off the bot shows offline but still answers.

**`#channels-roles` text** (pin it, make the channel read-only): explains Channels & Roles → Customize
(computer) / server name → Channels & Roles (phone), the ✈️🛩️🛫💼 choice, 📘 book = 25% faster, `/me` to check,
Standard used until a type is picked. Players pick in Discord's built-in page, not in this channel.

**Then (Claude):** step 6 private beta; step 8 paid extra requests once Torn staff answer; v2 shared role-ping alerts. Optional later: role buttons inside
`#channels-roles` (needs bot token + Manage Roles, ~½ day); own `/verify` if YATA stays broken.

## Owner to-do (only you can do these)
- [x] Ask YATA and Prometheus owners about Discord use: OK from both (2026-10-15)
- [x] Confirm with YATA that their bot can verify members in this server: works for new players (2026-10-17)
- [ ] Check Torn's rules on bots and data sharing
- [x] Create the Discord server + application (app id 1560361445181628426); 5 travel roles made (2026-10-15)
- [x] Add the YATA bot, set up `#verify`, the Verified role, and hide other channels from unverified members
- [x] Turn off "Change Nickname" for @everyone and all roles (2026-10-16; 2FA for mod actions on too). No mods yet: owner is the only admin
- [ ] Pick 1–2 mods
