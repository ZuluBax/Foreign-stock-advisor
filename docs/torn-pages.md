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

## Not yet observed
- The in-flight travel page (departure/arrival times) — needed for flight history.
- The travel agency page (choosing a destination).
