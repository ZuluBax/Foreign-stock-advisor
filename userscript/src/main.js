// Entry point. Informational only: this script never clicks, travels, buys or sells, and
// never requests torn.com pages itself — it only talks to our own Worker.

import { createPrefsStore, gmStorage } from './storage/prefs.js';
import { createApiClient, gmTransport } from './services/apiClient.js';
import { createStockService } from './services/stockService.js';
import { mountPanel } from './ui/panel.js';
import { createAlerter, CHECK_EVERY_MS } from './services/alerts.js';
import { createRecorderWatch, WATCH_EVERY_MS } from './services/recorderWatch.js';
import { flightMinutesFor, getDestination, DESTINATIONS, setLearnedFlightTimes } from './config/destinations.js';
import { parseAbroadShop, parseFlight, parseTravelAgency } from './torn/pages.js';
import { createTripLog } from './services/tripLog.js';

/* global __API_BASE__, __VERSION__ */

function start() {
  if (window.top !== window.self) return; // don't mount inside Torn's iframes
  if (document.getElementById('tfsfa-root')) return; // guard against double-injection
  const prefs = createPrefsStore(gmStorage());
  // Use the player's own flight times (learned from the Travel Agency) everywhere, from the start.
  setLearnedFlightTimes(prefs.load().flightTimes);
  const api = createApiClient({ baseUrl: __API_BASE__, transport: gmTransport(), getToken: prefs.getToken });
  const stock = createStockService({ api });
  const trips = createTripLog(gmStorage());
  const panel = mountPanel({ prefs, stock, api, trips, version: __VERSION__ });
  watchTravelPage({ prefs, trips, panel });

  /* global GM_notification */
  const notify = (title, text) => {
    try {
      GM_notification({ title, text, timeout: 15_000 });
    } catch {
      // Notifications unavailable in this userscript manager: the panel still shows everything.
    }
  };
  const alerter = createAlerter({ stock, prefs, storage: gmStorage(), notify, flightMinutesFor, getDestination });
  setInterval(() => alerter.check().catch(() => {}), CHECK_EVERY_MS);
  // Admins only (checked inside): warns once if the server's stock recorder stops.
  const recorderWatch = createRecorderWatch({ stock, prefs, storage: gmStorage(), notify });
  setInterval(() => recorderWatch.check().catch(() => {}), WATCH_EVERY_MS);
}

/**
 * Only on Torn's travel page, which the player opened themselves: read what's shown (abroad shop or
 * in-flight progress) once Torn has drawn it. Read-only — nothing is clicked or fetched.
 */
function watchTravelPage({ prefs, trips, panel }) {
  if (!/[?&]sid=travel\b/.test(location.search)) return;
  let timer = null;
  const read = () => {
    const shop = parseAbroadShop(document);
    if (shop) {
      const patch = {};
      // Carry limit straight from Torn's "purchased 0 / 28 items" line.
      if (Number.isInteger(shop.capacity) && shop.capacity > 0 && shop.capacity !== prefs.load().capacity) patch.capacity = shop.capacity;
      // Show the country you're standing in.
      const here = DESTINATIONS.find((d) => d.name.toLowerCase() === String(shop.countryName).toLowerCase());
      if (here && here.id !== prefs.load().destinationId) patch.destinationId = here.id;
      if (Object.keys(patch).length) {
        prefs.update(patch);
        panel.reloadPrefs();
      }
      if (trips.recordLanding(shop)) panel.reloadTrips();
      return;
    }
    // Travel Agency with a destination picked: remember the real flight time Torn shows.
    const agency = parseTravelAgency(document);
    if (agency) {
      const dest = DESTINATIONS.find((d) => d.name.toLowerCase() === agency.countryName.toLowerCase());
      const known = prefs.load().flightTimes ?? {};
      if (dest && known[agency.method]?.[dest.id] !== agency.minutes) {
        const flightTimes = { ...known, [agency.method]: { ...(known[agency.method] ?? {}), [dest.id]: agency.minutes } };
        prefs.update({ flightTimes });
        setLearnedFlightTimes(flightTimes);
        panel.reloadPrefs();
      }
      return;
    }
    const flight = parseFlight(document);
    if (flight && trips.recordFlight(flight)) panel.reloadTrips();
  };
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(read, 800); // React redraws in bursts; read once it settles
  });
  observer.observe(document.body, { childList: true, subtree: true });
  setTimeout(read, 1500);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
