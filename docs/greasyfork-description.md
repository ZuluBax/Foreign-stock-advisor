# Torn Foreign Stock Flight Advisor

See what's in stock abroad, what it costs, what it's worth back home — and **when to start your flight** so you land just as the shelf restocks.

A small floating panel on Torn. **Informational only:** it never flies, buys, sells or clicks anything for you.

**Everything is free for everyone.** No Premium, no payments, and you don't need to sign in to see predictions.

---

## Stock, prices and profit

- **Live stock** for every item in every country, checked every minute
- **Prices abroad**, plus an **estimated price on arrival** and a likely price range
- **Market price** (Torn's recent Item Market average for the most profitable items, otherwise Torn's market value) and **profit per item** — sort any country's list by profit
- **How often it's in stock** — items that are rarely on the shelf are marked in red
- **Chance of stock if you leave now** — from how long stock has lasted after recent restocks
- **Works in Torn PDA** (phone app) — sign in with one tap using the key you already gave Torn PDA
- **Profit per trip** — reads your carry limit automatically when you're in a foreign shop
- **✈ Best trips right now** — the 10 most profitable items (profit per hour) likely still in stock when you land if you leave now, checked against how fast each shelf sells out
- **Restock alerts** — star up to 10 items and get a notification when they come back while you're in that country (while a Torn tab is open). From Torn the shelf would be empty again before you landed, so there you get "time to leave" alerts instead. Standing in the shop? The alert comes the moment the page shows the restock. Alerts stay on screen until you click them — send a test one from ⚙ Settings
- **Trip history** — your trips are logged automatically
- **✈ In the air** — while you fly, see when you land, and whether you'll land early, on time or late for the restock
- **Cash to take** — how much money to carry for a full load, at the highest likely price
- Movable, resizable panel that remembers where you left it. Closed, it shrinks to a 🌎 button you can drag anywhere on the screen (or move with the arrow keys)

## Restock predictions (Beta)

Please sign in (⚙ → Account) and keep **Share trip reports** on if you can: each landing tells us whether the prediction was right.

- **Predicted restock time** (always an estimate, shown with a likely window)
- **Chance of stock when you land** just after the restock — some shelves sell out in minutes
- **When to leave Torn** so you land on time — for your travel method
- **⏱ Max wait abroad** (⚙ Settings) — happy to wait a few minutes in the shop? Choose up to 5, 10, 15 or 20 minutes and the advice lands you a little *before* the predicted restock, so a late restock doesn't catch you out. On past Xanax data this found stock about 3 times in 4 with a 10-minute wait, against about half the time with no wait; the typical wait was 2–5 minutes. You stand abroad with cash while you wait, so think about mugging. Default: don't wait.
- **Best trips include sold-out items** predicted to restock around when you land
- **"Time to leave" alerts** for your starred items
- **"Restock soon" alerts** when you're already abroad: 10 minutes before a starred item's predicted restock, so you can get your cash ready
- **Confidence** for each prediction, based on how often we've actually been right
- **Historical accuracy** — every prediction is checked against what really happened, and the results are shown in the panel

---

## Your API key and privacy

| | |
|---|---|
| **Key access level** | Public Only is enough. |
| **What we store** | Your Torn player ID. If **Share trip reports** is on: when you landed abroad, your flight type and times, what that shop showed, and restocks you saw happen on the shop page. |
| **Your key** | Checked with Torn once, then stored only as a one-way scrambled code (a hash). The real key is never kept. |
| **Torn PDA** | "Sign in with your Torn PDA key" sends the key PDA gave the script (it may have more access than we need) — used the same way, only to confirm who you are. On PDA, your settings and sign-in are saved in torn.com's page storage, which other scripts you install can read. |
| **Data sharing** | Nobody. Your data is not sold or shared. |
| **Trip reports** | **On by default — turn off any time in ⚙ Settings → Your trips.** Used only to check and improve restock predictions. Never shown to other players, never sold. Deleted automatically after 28 days. |
| **Settings and trip history** | Stay in your browser. |

The script only talks to its own server, never to anyone else.

**Full privacy notice** (who runs this, your rights, how long everything is kept, how to complain to the ICO):
https://github.com/ZuluBax/Foreign-stock-advisor/blob/main/docs/PRIVACY.md

## About the "tracking" label

GreasyFork shows every script marked "tracking" with the same general warning ("will track your browsing").
Here is exactly what that means for **this** script — nothing more.

**✅ What is sent — only if you are signed in and "Share trip reports" is on:**
one small **trip report** each time you open a foreign shop after landing:
- which country you landed in
- your flight type (Standard, Airstrip, Private or Business) and when you left and landed — only if the
  script saw your flight
- when you opened the shop
- the items in that shop, with their stock and price at that moment

and one tiny **restock sighting** when a shelf goes from 0 to in stock while that shop page is open:
- which country and item, the stock shown, and the two times around it ("0 at 10:56:50, in stock at 10:57:05")

It is linked to your Torn player ID, so the same landing or restock isn't counted twice.

**❌ What is never sent or collected:**
- Your browsing. The script does not record which pages you visit, on Torn or anywhere else.
  The only Torn page it reads is the travel page (shop abroad, Travel Agency, in-flight), and only to
  show you things in the panel.
- Your money, items, inventory, messages, attacks, faction, or anything about other players.
- What you buy abroad, or how much.
- Your API key (only a scrambled one-way code of it is kept, to recognise your sign-in).
- Your trip history list, watch list and settings — these stay in your browser.

**💾 Is it saved?**
- **Trip reports and restock sightings:** yes, on our server, so predictions can be checked against real
  landings and restock times made more exact — and **deleted automatically after 28 days**. Want yours gone sooner? Message **LordZulu [3954550]** in Torn.
- **Turned off?** Nothing is sent from then on.
- **Our server host (Cloudflare)** keeps short technical logs of requests to our server (which can include
  your IP address) for **3 days** to help fix problems. We don't copy or keep them anywhere else.

## Honest about predictions

Restock times are **predictions, not promises**. Torn doesn't publish restock times, so we learn the pattern from stock history. Every prediction is measured afterwards, and the panel shows how often we got it right. Treat every time as "approximately".

## Credits

- Stock data: **YATA** (yata.yt) and **Prometheus** (prombot.co.uk), used with their owners' permission.
- Flag images: **Twemoji** v15.1.0, © Twitter/X and contributors, CC-BY 4.0.
- Licence: **MIT**.

Questions or bugs? Message **LordZulu [3954550]** in Torn.
