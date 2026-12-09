// Preferences + secrets live in the userscript manager's storage (GM_*), never
// in the DOM or localStorage, which Torn's page scripts could read.
// A storage adapter is injected so this is testable outside Tampermonkey.

const PREFS_KEY = 'tfsfa.prefs.v1';
const TOKEN_KEY = 'tfsfa.sessionToken.v1';
// Last known signed-in user, so the panel can show "Signed in as …" instantly on every page
// while the server re-checks the session in the background.
const USER_KEY = 'tfsfa.user.v1';

export const DEFAULT_PREFS = Object.freeze({
  destinationId: 'jap',
  itemId: 206, // Torn item id (Xanax)
  travelMethod: 'standard',
  filter: 'all',
  /** Item category chip: 'all' or an id from CATEGORIES in ui/views.js. */
  category: 'all',
  /** Watched shelves for alerts: [{ country, itemId, name }] */
  watches: [],
  /** How many items the player can carry per trip (they enter it; we don't guess). */
  capacity: null,
  /** List order: 'name' or 'profit'. */
  sort: 'name',
  /** Selling fee used for trip totals, Best trips and 💰: 'sale' (5%), 'anon' (10%) or 'none'. */
  tripFee: 'sale',
  /** The player's real flight times read from Torn's Travel Agency: { method: { destinationId: minutes } }. */
  flightTimes: {},
  /** City -> destination id, read from the Travel Agency list ("Japan - Tokyo"); the flight page names cities. */
  cities: {},
  /** Last Travel Agency pick { countryId, method, minutes, at }: ties the next flight to its method and start. */
  lastPick: null,
  /** "Max wait abroad" in minutes (0, 5, 10, 15, 20; owner 2026-11-15): may land before the restock and wait. */
  maxWaitMin: 0,
  /** Send trip reports (landings) to our server. Owner decision 2026-09-25: on by default, player can turn off. */
  shareTrips: true,
  // height: null = fit the content (up to the screen); a number once the player drags it taller/shorter.
  // listHeight: null = the default item-list height; a number once the player drags the list corner.
  // launcherX/Y: where the closed-panel 🌎 button sits; null = bottom-right corner (owner 2026-12-09: movable).
  panel: { x: null, y: null, width: 340, height: null, listHeight: null, minimised: false, closed: false, launcherX: null, launcherY: null },
});

export function gmStorage() {
  /* global GM_getValue, GM_setValue, GM_deleteValue */
  return {
    get: (k, d) => GM_getValue(k, d),
    set: (k, v) => GM_setValue(k, v),
    del: (k) => GM_deleteValue(k),
  };
}

export function createPrefsStore(storage) {
  function load() {
    const raw = storage.get(PREFS_KEY, null);
    if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_PREFS);
    // Merge so new default fields appear after an update without wiping old prefs.
    return {
      ...structuredClone(DEFAULT_PREFS),
      ...raw,
      panel: { ...DEFAULT_PREFS.panel, ...(raw.panel ?? {}) },
    };
  }

  return {
    load,
    save(prefs) {
      storage.set(PREFS_KEY, prefs);
    },
    update(patch) {
      const next = { ...load(), ...patch };
      if (patch.panel) next.panel = { ...load().panel, ...patch.panel };
      storage.set(PREFS_KEY, next);
      return next;
    },
    getToken: () => storage.get(TOKEN_KEY, null),
    setToken: (t) => storage.set(TOKEN_KEY, t),
    clearToken: () => {
      storage.del(TOKEN_KEY);
      storage.del(USER_KEY);
    },
    getUser: () => {
      const u = storage.get(USER_KEY, null);
      return u && typeof u === 'object' && Number.isInteger(u.tornUserId) ? u : null;
    },
    setUser: (u) => storage.set(USER_KEY, u),
  };
}
