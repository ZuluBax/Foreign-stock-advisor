// Entry point. Informational only: this script never clicks, travels, buys or sells, and
// never requests torn.com pages itself — it only talks to our own Worker.

import { createPrefsStore, gmStorage } from './storage/prefs.js';
import { createApiClient, gmTransport } from './services/apiClient.js';
import { createStockService } from './services/stockService.js';
import { mountPanel } from './ui/panel.js';
import { createAlerter, CHECK_EVERY_MS } from './services/alerts.js';
import { createRecorderWatch, WATCH_EVERY_MS } from './services/recorderWatch.js';
import { flightMinutesFor, getDestination, DESTINATIONS, setLearnedFlightTimes } from './config/destinations.js';
import { parseAbroadShop, parseDestinationCities, parseFlight, parseTravelAgency } from './torn/pages.js';
import { createTripLog } from './services/tripLog.js';
import { createTripReporter, buildTripReport } from './services/tripReporter.js';
import { createSightingWatcher, createSightingReporter } from './services/sightings.js';
import { learnCities, resolveFlight, isInAir, HOME } from './services/flightTracker.js';
import { pdaKey, inPda } from './services/pda.js';
import { isViewing } from './services/viewing.js';

/* global __API_BASE__, __VERSION__ */

const SHOP_RECHECK_MS = 15_000;

/* global GM_notification */
/**
 * Alerts stay on screen until clicked (was a 15 s timeout: a "time to leave" alert could come and go
 * unseen — idea from Travel Stock Alert). Per Tampermonkey's docs: no `timeout` = no auto-close; a `tag`
 * keeps it through a page reload (and a new alert with the same title replaces the old one); clicking
 * brings the Torn tab back. `sticky: false` for the test alert. Torn PDA shows these as a confirm() box.
 */
function notify(title, text, { sticky = true } = {}) {
  try {
    GM_notification({
      title,
      text,
      tag: `tfsfa:${title}`,
      ...(sticky ? {} : { timeout: 10_000 }),
      onclick: () => {
        try {
          window.focus();
        } catch {
          // Some browsers refuse focus from a notification; the alert still did its job.
        }
      },
    });
    return true;
  } catch {
    // Notifications unavailable in this userscript manager: the panel still shows everything.
    return false;
  }
}

function start() {
  if (window.top !== window.self) return; // don't mount inside Torn's iframes
  if (document.getElementById('tfsfa-root')) return; // guard against double-injection
  const prefs = createPrefsStore(gmStorage());
  // Use the player's own flight times (learned from the Travel Agency) everywhere, from the start.
  setLearnedFlightTimes(prefs.load().flightTimes);
  const api = createApiClient({ baseUrl: __API_BASE__, transport: gmTransport(), getToken: prefs.getToken });
  const stock = createStockService({ api, maxWaitMin: () => prefs.load().maxWaitMin });
  const trips = createTripLog(gmStorage());
  const alerter = createAlerter({ stock, prefs, storage: gmStorage(), notify, flightMinutesFor, getDestination, inAir: () => isInAir(trips.currentFlight(), Date.now()), abroadIn: () => trips.abroadIn() });
  const panel = mountPanel({ prefs, stock, api, trips, version: __VERSION__, pda: { key: pdaKey(), active: inPda() }, notify });
  // Trip reports that failed to send last time get another go on every page load.
  const reporter = createTripReporter({ api, prefs, storage: gmStorage() });
  reporter.flush().catch(() => {});
  const sightings = { watcher: createSightingWatcher(), reporter: createSightingReporter({ api, prefs, storage: gmStorage() }) };
  sightings.reporter.flush().catch(() => {});
  watchTravelPage({ prefs, trips, panel, reporter, stock, alerter, sightings });
  setInterval(() => alerter.check().catch(() => {}), CHECK_EVERY_MS);
  // Admins only (checked inside): warns once if the server's stock recorder stops.
  const recorderWatch = createRecorderWatch({ stock, prefs, storage: gmStorage(), notify });
  setInterval(() => recorderWatch.check().catch(() => {}), WATCH_EVERY_MS);
}

/**
 * Only on Torn's travel page, which the player opened themselves: read what's shown (abroad shop or
 * in-flight progress) once Torn has drawn it. Read-only — nothing is clicked or fetched.
 */
function watchTravelPage({ prefs, trips, panel, reporter, stock, alerter, sightings }) {
  let timer = null;
  const read = () => {
    // Torn's scripting rules: only read the page while the player is actively viewing it. A hidden or
    // unfocused tab is skipped entirely (no parsing, no alerts, no reports), and we read again the moment
    // the player comes back (see the visibilitychange and focus listeners below).
    if (!isViewing(document, { requireFocus: !inPda() })) return;
    // Checked on every read, not once at load: if Torn ever switches to the travel page without a full
    // reload (its pages are React), a load-time check would never start reading it (found 2026-09-26
    // comparing with Travel Stock Alert, which watches Torn's history changes for this).
    if (!/[?&]sid=travel\b/.test(location.search)) return;
    const shop = parseAbroadShop(document);
    if (shop) {
      const patch = {};
      // Carry limit straight from Torn's "purchased 0 / 28 items" line.
      if (Number.isInteger(shop.capacity) && shop.capacity > 0 && shop.capacity !== prefs.load().capacity) patch.capacity = shop.capacity;
      // Show the country you're standing in.
      const here = DESTINATIONS.find((d) => d.name.toLowerCase() === String(shop.countryName).toLowerCase());
      if (here && here.id !== prefs.load().destinationId) patch.destinationId = here.id;
      // The shop's own numbers beat our feed (which runs ~1 min behind); redraw only when they changed.
      const shopChanged = here ? stock.observeShop(here.id, shop.items) : false;
      // A watched item restocking on the page you're looking at: alert now, not a minute later.
      if (here && shopChanged) alerter.onShopPage(here.id, shop.items);
      // Any shelf going 0 -> stock here is a restock seen live: share it (switch-gated) to sharpen predictions.
      if (here) for (const seen of sightings.watcher.observe(here.id, shop.items, Date.now())) sightings.reporter.send(seen).catch(() => {});
      if (Object.keys(patch).length) {
        prefs.update(patch);
        panel.reloadPrefs();
      } else if (shopChanged) panel.refresh();
      if (here) learnCityFromLanding(here.id);
      // Before recordLanding: the landing entry ends the flight.
      const flight = here ? trips.flightInto(here.id) : null;
      if (trips.recordLanding(shop)) {
        panel.reloadTrips();
        if (here) reporter.send(buildTripReport({ countryId: here.id, shop, flight, seenAt: Date.now() })).catch(() => {});
      }
      return;
    }
    // Travel Agency: learn every destination's city ("Japan - Tokyo"); the flight page only names cities.
    const learned = learnCities(prefs.load().cities, parseDestinationCities(document));
    if (learned) prefs.update({ cities: learned });
    // Travel Agency with a destination picked: remember the real flight time Torn shows.
    const agency = parseTravelAgency(document);
    if (agency) {
      const dest = DESTINATIONS.find((d) => d.name.toLowerCase() === agency.countryName.toLowerCase());
      const known = prefs.load().flightTimes ?? {};
      // The pick ties the next flight to its method and departure time (resolveFlight).
      if (dest) prefs.update({ lastPick: { countryId: dest.id, method: agency.method, minutes: agency.minutes, at: Date.now() } });
      if (dest && known[agency.method]?.[dest.id] !== agency.minutes) {
        const flightTimes = { ...known, [agency.method]: { ...(known[agency.method] ?? {}), [dest.id]: agency.minutes } };
        prefs.update({ flightTimes });
        setLearnedFlightTimes(flightTimes);
        panel.reloadPrefs();
      }
      return;
    }
    const flight = parseFlight(document);
    if (flight) {
      const p = prefs.load();
      const facts = resolveFlight({ flight, cities: p.cities, lastPick: p.lastPick, now: Date.now() });
      if (trips.recordFlight({ ...flight, ...facts })) {
        // Flying abroad: show that country in the panel, so the in-air box can compare with its restock.
        if (facts.countryId && facts.countryId !== HOME && facts.countryId !== p.destinationId) prefs.update({ destinationId: facts.countryId });
        panel.reloadPrefs();
        panel.reloadTrips();
      }
    }
  };

  // First landing in a country whose city we didn't know (Travel Agency never opened): the flight
  // that just landed tells us its city. Fills in that flight's country too.
  function learnCityFromLanding(countryId) {
    const f = trips.entries().at(-1); // the flight that just landed, not yet closed by a landing entry
    if (!f || f.type !== 'flight' || f.countryId || String(f.to).toLowerCase() === HOME) return;
    const since = Date.now() - f.arrivalAt;
    if (since < -2 * 60_000 || since > 60 * 60_000) return; // same window as tripLog.flightInto
    const learned = learnCities(prefs.load().cities, [{ countryName: DESTINATIONS.find((d) => d.id === countryId)?.name, city: f.to }]);
    if (learned) prefs.update({ cities: learned });
    trips.recordFlight({ from: f.from, to: f.to, remainingMs: f.arrivalAt - Date.now(), countryId });
  }
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(read, 800); // React redraws in bursts; read once it settles
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(read, 1500);
  // Back in front: read now, so a restock that happened while away is not missed (or reported late).
  const readSoon = () => {
    clearTimeout(timer);
    timer = setTimeout(read, 800);
  };
  document.addEventListener('visibilitychange', readSoon);
  window.addEventListener('focus', readSoon);
  // Re-read an open shop regularly even when nothing changes: "still 0 at 10:56:50" is what makes a
  // restock sighting tight (a page with no changes fires no mutations to read on).
  setInterval(() => {
    if (/[?&]sid=travel\b/.test(location.search) && parseAbroadShop(document)) read();
  }, SHOP_RECHECK_MS);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
