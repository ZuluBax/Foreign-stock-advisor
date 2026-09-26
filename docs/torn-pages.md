# Torn page layouts (observed, not guessed)

## Abroad shop page — observed 2026-09-23 16:55 UTC, owner abroad in Switzerland

Read-only inspection of the live page in the owner's browser (TornTools installed). Every value below
was checked against YATA's export at the same minute: all 18 items matched on item id, cost and stock
(Edelweiss differed 5,273 vs 5,330 — players buying between the two reads).

- URL: `https://www.torn.com/page.php?sid=travel` (same URL as the travel page when abroad)
- Root: `div#travel-root` inside `div.content-wrapper.travelling`
- Country: `h4[class^="title___"]` → text `Switzerland`
- Info line: `You are in Switzerland and have $0. You have purchased 0 / 28 items so far.`
  → carry capacity is on the page (`/ 28`)
- Shops: `div[class^="shops___"]` > sections with `[class^="shopHeader___"]` (General Store, Arms Dealer, Black Market)
- One item = one `li`; its buy form has a stable id: **`form#item-<TORN_ITEM_ID>-form`** (e.g. `item-273-form` = Chamois Plushie)
- Name: element with class starting `itemName___` (a `button.itemNameButton___…` inside)
- Cost: `span[class^="displayPrice___"]` → `$400` (a sibling `neededSpace___` span repeats it, aria-hidden)
- Stock: cell with class starting `tabletColC___`; text is `stock 0` — the word "stock" is a screen-reader
  span `srOnly___`; the number follows (with thousands commas, e.g. `5,273`)

**Rules for any code reading this page**
- Torn's class names end in build hashes (`cell___wu8_h`) that change on Torn deploys: match **prefixes only**.
- **Ignore TornTools additions**: the "Abroad Item Filter", the **Profit** column, and every `data-tt-*` attribute.
  Players without TornTools won't have them.
- Read only the page the player opened themselves; never fetch torn.com pages from the script.

## In-flight page — observed 2026-09-23 ~17:30 TCT, owner flying Zurich → Torn by airstrip

- URL: the same `page.php?sid=travel`; `h4[class^="title___"]` reads `Traveling`
- Route (Torn's own): a `span` inside `[class^="progressTextLineBreaker___"]` in `section[class^="flightProgressSection___"]`
  → text `Zurich to Torn.` (Torn uses **city** names here, e.g. Zurich — not the country name)
- Time left (Torn's own): `time[datetime="1h 58m 16s"]` inside `#travel-root`
- `Landing at 20:28:11.` is **TornTools** (`div.tt-landing-time`) — ignore it; compute arrival = now + time left
- Torn draws this section **in stages**: 2.5 s after navigation the section existed but was empty. Readers
  must wait for DOM changes (the userscript uses a debounced MutationObserver). Re-checked on a second load
  (same flight): spans read `"Zurich to Torn."`, `"."`, `"Remaining Flight Time - 01:53:15"`; the parser
  returned `{ from: 'Zurich', to: 'Torn', remainingMs: 6795000 }`.
- Flight-time check: Switzerland by airstrip = 175 min × 0.7 = 2h 2m in our config; Torn's timer showed
  1h 58m left a few minutes after take-off — consistent.

- Flight tracker (v0.16.0): `parseDestinationCities` reads EVERY `destinationRadio___*` aria-label
  ("Country - City"), picked or not, to map the in-flight page's city names to countries.

## Not yet observed
- The travel agency page (choosing a destination).
- City names for the other 10 destinations in the in-flight "X to Y" text (only "Zurich" seen) — don't map
  cities to countries until each has been seen.

## Travel Agency (`page.php?sid=travel`, in Torn) — observed 2026-09-23

- Flight type: `<input type="radio" name="travelType" value="1..4">` inside `fieldset.travelTypeSelector___*`.
  1 = Standard, 2 = Airstrip, 3 = Private, 4 = Business. Types the player doesn't have are
  `label.disabled___*` and can't be selected.
- Destinations: `input.destinationRadio___*` with `aria-label="Japan - Tokyo"` (country - city).
- Nothing about times is in the page until the player picks a destination. Then
  `div.flightDetailsGrid___*` shows e.g. `Japan | - Tokyo | Flight Time - | 02:29 | 2 hours, and 29 minutes | Price - | No charge | BCT | TRAVEL`.
- The time shown is the player's REAL time, perks included. Torn changed travel times in June 2026 (ahead of
  "Travel 2.0"), which is why every Standard time was
  ~5% below the community table (Japan 3h33m vs 3h45m) and Airstrip was exactly 0.7 x Standard.
  Owner's times (min), Standard / Airstrip: mex 24/17, cay 33/23, can 39/27, haw 127/89, uni 151/106,
  arg 158/111, swi 166/116, jap 213/149, chi 229/160, uae 257/180, sou 282/197.
- The userscript reads this passively (`parseTravelAgency`) whenever the player picks a destination, and
  learns their times (`flightTimes` pref → `setLearnedFlightTimes`). It never clicks TRAVEL.
- Full table for all four flight types (and a separate "With Book" table, ~25% faster):
  https://wiki.torn.com/wiki/Travel — "Flight Information (Without Book)", read 2026-09-23 via a real
  browser (the wiki answers 403 to scripted fetches). Copied into `FLIGHT_TABLE` in
  `userscript/src/config/destinations.js`. Standard/Airstrip match the owner's Travel Agency exactly.

## Abroad shop updates live (owner, 2026-09-26)
- Stock numbers on the abroad shop change without a reload (e.g. Japan Xanax counting down as players buy).
  Our MutationObserver (main.js `watchTravelPage`) re-reads on every change, so the panel and the instant
  restock alert (`alerter.onShopPage`) follow the page live.
