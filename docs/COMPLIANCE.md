# Legal, privacy and accessibility check

Last pass: 2026-12-09 (legal-and-accessible skill, 24 checks).

**Scope:** a free, non-commercial fan tool for Torn City: a userscript (GreasyFork) that shows a panel on torn.com,
a Cloudflare Worker API with a D1 database, and the FSA Discord bot. Run by one private individual as a hobby.
No sales, no ads, no analytics. Players are worldwide (anyone who plays Torn); UK law is the base.

**This is not legal advice.** It is a careful check against the user's standard; nothing here is high-risk enough
to need a solicitor today (see 21–22).

| # | Check | Status | Notes |
|---|---|---|---|
| 1 | Privacy policy | **Fixed** | The GreasyFork description and the panel's sign-in table already covered what is sent, but not who runs it, legal reasons, retention of the player ID / key hash / sessions, the Discord bot, Cloudflare and Torn as recipients, rights or the ICO. New full notice: `docs/PRIVACY.md`, linked from the panel's sign-in box, the GreasyFork description and the Discord #📖-commands guide. |
| 2 | Terms and conditions | N/A | Free, no sales, no user posts. The MIT licence disclaims warranty; the description and panel say "informational only" and "predictions, not promises". |
| 3 | Cookie policy | **Fixed** | No cookies. The script's own storage keys are listed in `docs/PRIVACY.md` ("What's kept in your browser"). |
| 4 | Cookie consent | OK | Everything stored is strictly necessary for features the player chose by installing the script and using them. No tracking, no third-party storage. No banner needed. |
| 5 | Refund policy | N/A | Nothing is sold (Premium removed in v0.26.0). |
| 6 | Form consent | OK | Sign-in is the only form; no marketing. Trip reports are on by default under legitimate interests with a clear switch (right to object), explained beside the switch and in the notice. |
| 7 | Data minimisation | **Fixed** | Expired sign-in sessions were never deleted; now deleted daily (`deleteExpiredSessions`). Player records (Torn ID, key hash) were kept forever; now deleted 30 days after last use with everything linked to them (`deleteInactiveUsers`, owner decision 2026-12-09). Old Premium subscription rows (Torn IDs + payment references) and the payment watcher's state had no purpose since v0.26.0; removed by migration `0010_remove_old_premium.sql` (owner approved). Tests in `worker/test/trips.test.ts`. |
| 8 | Analytics | OK | None. The only network calls are to the script's own server (`@connect` limited to the API host). |
| 9 | Third-party embeds | OK | None. Flags are inline SVG; no web fonts, CDNs, iframes or widgets. |
| 10 | ICO fee | Open | Hobby, no income. Owner to run the ICO self-assessment (ico.org.uk/fee) once and note the answer here. |
| 11 | Accessible | **Fixed** / OK | Panel is in a shadow root with real `button`/`select`/`input`, `aria-label`s on icon buttons, `aria-pressed` on toggles, `role="alert"` on errors, reduced-motion respected. Fixed: icon buttons were 22 px (now 24 px) and chips/watch buttons about 19 px tall (now min 24 px), WCAG 2.5.8. |
| 12 | Alt text | OK | Flags are `aria-hidden` next to the country name; icon-only buttons have names ("Settings", "Minimise", "Close", "Open Foreign Stock Advisor"). The 💰 and ★ marks have labels. |
| 13 | Colour contrast | **Fixed** | Measured (WCAG formula): white text on the blue accent buttons/chips/Beta badge was **2.72:1** → dark text, **6.88:1**. Input and select borders were 1.22:1 → new `--edge` colour, **3.3:1**. All other text pairs measured 4.79:1 to 14.6:1. |
| 14 | Keyboard forms | **Fixed** / OK | All controls are native and focusable with visible focus outlines. Fixed: the API key box relied on a placeholder; it now has a visible `<label>` (test in `userscript/test/panel.test.js`). |
| 15 | Button labels | OK | "Sign in", "Sign out", "Send a test alert", "Clear history", "✈ Best trips right now", "← Back". The new privacy link says it opens GitHub in a new tab. |
| 16 | Accessibility testing | Open | Not run: axe/Lighthouse need the panel live on torn.com (signed-in Torn page). Done instead: code review of every control, contrast measured by script, jsdom tests. Owner to do a keyboard-only pass on torn.com after the next GreasyFork update. |
| 17 | Fake reviews | OK | No reviews, ratings, testimonials or user counts anywhere. |
| 18 | Unsupported claims | **Fixed** | The panel's "Max wait abroad" tip said "over half waiting up to 20 min" for Japan Xanax by Airstrip; no record of that figure was found. Replaced with the documented Xanax walk-forward (189 guesses: 52% no wait, 76% at 10 min, `docs/prediction-model.md`), matching the GreasyFork text. Other figures (accuracy, "checked every minute") come from live measurements. |
| 19 | Business details | N/A | Not trading. Contact (Torn message to LordZulu) is shown in the description and notice. |
| 20 | Image copyright | **Fixed** | `docs/ASSET_LICENCES.md` added. Twemoji CC-BY 4.0 is credited; YATA/Prometheus permission is the owner's statement. |
| 21 | Local laws | OK / Open | Online Safety Act: no user posts on our service (the Discord server is hosted by Discord). No gambling, money or regulated advice (in-game money only). Children: depends on Torn's minimum age; we collect very little either way. Trade marks: "Torn" is used only to say what game it works with; low risk. Discord: put the privacy URL in the Developer Portal (Open). GOV.UK Service Standard: privacy, accessibility and plain language covered by this pass. |
| 22 | Outside the UK | Open (low risk) | Players worldwide, so EU GDPR may apply. Data is minimal, nothing sold and no tracking, so risk is low; the notice already gives EU-level rights. An EU representative (Art. 27) is likely not needed for occasional, low-risk processing, but that is a judgement, not verified legal advice. |
| 23 | Other legal risk | OK | No card data, no health data, no location tracking, no automated decisions. API keys are hashed. Using YATA/Prometheus data relies on their permission (keep a copy of it). |
| 24 | Keep it current | OK | Notice has a date; `retention.ts` comments say to keep the panel, description and notice in sync. |

## Data inventory

- **Server (D1):** `users` (Torn ID, created, last seen) and `api_keys` (HMAC of key), both deleted 30 days after last use; `sessions` (hash, 30 days),
  `trip_reports` + `restock_sightings` (28 days), `discord_usage` (HMAC of Discord ID, deleted next day),
  `discord_reminders` (Discord ID, deleted when sent or 15 min after due). Old `subscriptions` table: dropped (migration 0010).
- **Player's device:** the `tfsfa.*` keys listed in `docs/PRIVACY.md`.
- **Third parties:** Cloudflare (host, logs ~3 days), Torn API (key check at sign-in), Discord (bot). YATA and
  Prometheus are pulled by the server and receive no player data.
- **No** cookies, analytics, ads, fonts, embeds or payments.

## Verification (2026-12-09)

- `npm test`: userscript 199, prediction engine 90, worker 182, all passed. New tests: expired-session clean-up,
  inactive-player clean-up (deletes linked rows, keeps active and still-signed-in players, player can sign in again),
  migration 0010 drops `subscriptions`, visible key label + privacy link.
- Contrast: computed with the WCAG luminance formula for every colour pair in `userscript/src/ui/styles.js`.
- Not done: axe / Lighthouse / screen reader on the live panel (needs torn.com), live check of Cloudflare's log
  retention, live check of the Discord guide after re-posting.

## Open items for the owner

1. Release: `npm run release` first (it applies migration 0010, which permanently deletes the old Premium rows), then upload the new userscript build to GreasyFork and paste the updated `docs/greasyfork-description.md`.
2. Then `npm run discord:channels`
   to post the guide with the privacy line.
3. Discord Developer Portal → your app → General Information → **Privacy Policy URL**: paste the `docs/PRIVACY.md` link.
4. ICO fee: run the self-assessment at ico.org.uk/fee and note the answer here.
5. Keep a copy (screenshot or message) of YATA's and Prometheus's permission.
6. Keyboard-only pass on torn.com after the update.

## Sources checked

- The legal-and-accessible skill (facts checked 2026-12-08 against ICO, CMA, gov.uk).
- WCAG 2.2 success criteria 1.4.3, 1.4.11, 2.5.8, 3.3.2 (contrast, non-text contrast, target size, labels).
- Not re-checked live this pass: Cloudflare log retention, Discord developer policy wording, Torn's minimum age.
