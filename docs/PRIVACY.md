# Privacy notice: Torn Foreign Stock Flight Advisor (FSA)

Last updated: 9 December 2026

This notice covers the FSA userscript (on GreasyFork), its server, and the FSA Discord bot.
It explains what we keep about you, why, for how long, and what you can do about it.

## Who we are

FSA is a free, fan-made tool for Torn City. It is run by one person, the Torn player **LordZulu [3954550]**,
as a hobby. It is not a company and is not run by or linked to Torn.

**Contact:** send a message to LordZulu [3954550] in Torn. You can also open an issue at
https://github.com/ZuluBax/Foreign-stock-advisor/issues, but issues are public, so don't put private details there.

## What we keep, why, and for how long

| What | When | Why | Legal reason (UK GDPR) | How long |
|---|---|---|---|---|
| Your **Torn player ID**, when you first and last signed in | You sign in | To know who you are, so trip reports aren't counted twice and admins can be recognised | Legitimate interests (running the tool fairly and safely) | Deleted automatically 30 days after you last used the tool |
| A **one-way scrambled code (hash) of your API key**. The key itself is never kept | You sign in | To recognise your sign-in | Legitimate interests | Deleted with your player ID, 30 days after you last used it |
| A **sign-in session** (stored only as a hash) | You sign in | To keep you signed in | Legitimate interests | 30 days, then deleted automatically |
| **Trip reports**: country, flight type, when you left and landed, when you opened the shop, the shop's items with stock and price | You land abroad, are signed in, and **Share trip reports** is on (it is on by default) | To check and improve restock predictions for everyone | Legitimate interests. You can object at any time by switching it off in ⚙ Settings → Your trips | 28 days, then deleted automatically |
| **Restock sightings**: country, item, stock shown and the two times around the restock | A shelf restocks while the shop page is open, under the same switch | To make restock times more exact | Legitimate interests (same switch) | 28 days, then deleted automatically |
| **Discord bot daily count**: a scrambled code of your Discord ID, the date and how many requests you made | You use a bot command | To share the free daily limit fairly | Legitimate interests | Deleted the next day |
| **Discord "Remind me"**: your Discord ID, the country, item, travel type and the time to remind you | You press ⏰ Remind me | To send you the DM you asked for | Legitimate interests (doing what you asked) | Deleted once the DM is sent, or 15 minutes after it was due if it can't be sent |
| **Technical logs** kept by our host, which can include your IP address | Any request to our server | To find and fix problems and abuse | Legitimate interests | About 3 days, kept by Cloudflare; we don't copy them elsewhere |

We do **not** collect your browsing, money, items, inventory, messages, faction, purchases or anything about
other players. Giving us data is never required: without signing in you can still use every feature except
trip reports, and with **Share trip reports** off nothing about your trips is sent.

We don't sell your data, use it for adverts, or make automated decisions about you.

## Who else handles it

- **Cloudflare** (USA, servers worldwide) hosts our server, database and logs. It may process data outside the UK
  under its own data processing terms.
- **Torn**: when you sign in, our server sends your key to Torn's API once, to check which player it belongs to.
- **Discord**: if you use the bot, Discord handles your messages under its own privacy policy.

The stock data sources (YATA and Prometheus) receive nothing about you.

## What's kept in your browser

The script keeps these in your userscript manager's storage (on Torn PDA: in torn.com's page storage, which
other scripts you install there can read). They never leave your device except as described above, and are
needed for the features you chose, so no consent banner is needed. Deleting the script and its stored data in your userscript manager removes them.

| Name | What it holds |
|---|---|
| `tfsfa.prefs.v1` | Your settings (destination, travel type, filters, panel position, watch list, switches) |
| `tfsfa.sessionToken.v1`, `tfsfa.user.v1` | Your sign-in session and Torn player ID |
| `tfsfa.trips.v1` | Your trip history (the last 10 shown in the panel). Clear it in ⚙ Settings |
| `tfsfa.pendingTrips.v1`, `tfsfa.pendingSightings.v1` | Reports waiting to be sent if our server was unreachable |
| `tfsfa.alerts.v1`, `tfsfa.alerts.lock.v1` | Which alerts were already shown, so you don't get them twice |
| `tfsfa.recorderWatch.v1`, `tfsfa.recorderWatch.lock.v1` | Admins only: the server health check |

## Your rights

You can ask to see the data we hold about you, correct it, delete it, limit how we use it, get a copy of it,
or object to us using it. Message LordZulu [3954550] in Torn and we'll reply within one month. Switching off
**Share trip reports** stops trip data from then on; ask if you want what's already stored deleted sooner.

If you're unhappy with how we handle your data, please tell us first. You can also complain to the UK
Information Commissioner's Office (ICO): https://ico.org.uk/make-a-complaint/

## Changes

When what we collect changes, we update this notice and the date at the top in the same release.
