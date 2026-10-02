// Floating panel. Pure DOM, rendered into a shadow root. All dynamic values go
// through textContent (never innerHTML) so nothing from the network can inject markup.

import { PANEL_CSS } from './styles.js';
import { h } from './dom.js';
import { itemList, itemDetail, adminView, accuracyLine, tripsView, bestTripsView, inAirView } from './views.js';
import { flightCheck, flyingAbroadTo } from '../services/flightTracker.js';
import { bestTrips } from '../util/bestTrips.js';
import { MAX_WATCHES } from '../services/alerts.js';
import { recorderLateMinutes, recorderDownMessage } from '../services/recorderWatch.js';
import { flagEl } from './flags.js';
import { tctDateWithLocal } from '../util/time.js';
import { DESTINATIONS, TRAVEL_METHODS, getDestination, flightMinutesFor } from '../config/destinations.js';
import { FEE_OPTIONS, feeFor } from '../util/profit.js';
import { oops, oopsBox } from './oops.js';

// Torn API ToS requires this disclosure wherever a key is requested.
const TOS_ROWS = [
  ['Data storage', 'Your Torn user ID and subscription status. Your key is stored only as a one-way hash. If "Share trip reports" is on: when you landed abroad, what the shop showed, and restocks you saw happen on the shop page, deleted after 28 days (you can turn this off in ⚙ Settings).'],
  ['Data sharing', 'Nobody. Your data is not sold or shared.'],
  ['Purpose of use', 'Confirm who you are so your settings and any Premium access follow you. Trip reports are used only to check and improve restock predictions.'],
  ['Key storage', 'Hashed on our server; not kept in your browser after sign-in.'],
  ['Key access level', 'Public Only is enough.'],
];

// 30 s, and each tick skips every cache (stock.refresh): 2026-09-26 a Switzerland shelf sold out at
// 08:28 TCT, the server knew by 08:28:05, but the panel showed stock until ~08:30 — a 60 s timer
// stacked on the browser reusing /api/stock for up to 60 s (max-age=60).
const REFRESH_MS = 30_000;
const LIST_MIN_HEIGHT = 80; // matches .list min-height in styles.js
const DEFAULT_ITEM_ID = 206; // Xanax

/**
 * @param {object} deps
 * @param {ReturnType<import('../storage/prefs.js').createPrefsStore>} deps.prefs
 * @param {ReturnType<import('../services/stockService.js').createStockService>} deps.stock
 * @param {ReturnType<import('../services/apiClient.js').createApiClient>|null} deps.api
 */
export function mountPanel({ prefs, stock, api, trips = null, now = () => Date.now(), host = document.body, autoRefresh = true, version = null, pda = { key: null, active: false }, notify = null }) {
  const container = h('div', { id: 'tfsfa-root' });
  const shadow = container.attachShadow({ mode: 'closed' });
  shadow.append(h('style', {}, PANEL_CSS));
  const root = h('div', { class: 'root' });
  shadow.append(root);
  host.append(container);

  let state = prefs.load();
  // Older versions stored the item as a slug ("xanax"); items are Torn ids now.
  if (!Number.isInteger(state.itemId)) state = prefs.update({ itemId: DEFAULT_ITEM_ID });
  // Signed in before? Show it straight away from the saved user; the server re-checks in the
  // background (restoreSession) and only a real 401 signs the player out.
  const savedUser = prefs.getToken() ? prefs.getUser() : null;
  let auth = !prefs.getToken()
    ? { status: 'signed_out', user: null, error: null }
    : savedUser
      ? { status: 'signed_in', user: savedUser, error: null }
      : { status: 'restoring', user: null, error: null };
  // How to buy Premium (server sends it only while Xanax payments are switched on).
  let payment = null;
  let checkingPayment = false;
  let accountOpen = false;
  let country = null;
  let listShownFor = null; // destination whose list is currently on screen (for scroll keeping)
  let listSizeWatch = null; // ResizeObserver on the current item list (rebuilt every render)
  let loadingCountry = false;
  let detail = null;
  let error = null;
  let siteAccuracy = null;
  let notice = null;

  const watchedHere = () => new Set((state.watches ?? []).filter((w) => w.country === state.destinationId).map((w) => w.itemId));
  function toggleWatch(row) {
    const list = state.watches ?? [];
    const exists = list.some((w) => w.country === state.destinationId && w.itemId === row.id);
    if (!exists && list.length >= MAX_WATCHES) {
      notice = `You can watch up to ${MAX_WATCHES} items. Remove one first.`;
      return render();
    }
    notice = null;
    state = prefs.update({
      watches: exists
        ? list.filter((w) => !(w.country === state.destinationId && w.itemId === row.id))
        : [...list, { country: state.destinationId, itemId: row.id, name: row.name }],
    });
    render();
  }

  const launcher = h('button', {
    class: 'launcher',
    title: 'Open Foreign Stock Advisor',
    'aria-label': 'Open Foreign Stock Advisor',
    onclick: () => setPanel({ closed: false, minimised: false }),
  }, '🌎');

  const body = h('div', { class: 'body' });
  const minBtn = h('button', { class: 'icon-btn', 'aria-label': 'Minimise', onclick: () => setPanel({ minimised: !state.panel.minimised }) }, '–');
  const closeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => setPanel({ closed: true }) }, '×');
  // ⚙ swaps the panel body to a settings view (trips, account, admin) so the main view stays short.
  let showSettings = false;
  // "Best trips right now" view: every country ranked by profit per hour (Premium adds predicted restocks).
  let showBest = false;
  let allCountries = null;
  let recorderLastRunAt = null; // admins: banner when the server's recorder has stopped
  let recorderFeedFailingSince = null; // ...and whether that is YATA failing rather than our cron
  let freePremiumUntil = null; // end of the free-Premium period while it is on (from /api/stock)
  let bestPredictions = null; // Map "country:itemId" -> { prediction, confidence }
  let bestPredictionsError = null;
  let bestLives = null; // Map "country:itemId" -> { lives, lastRestockAt } (free: sell-out speed)
  let bestLivesError = null;
  const settingsBtn = h('button', {
    class: 'icon-btn',
    'aria-label': 'Settings',
    'aria-pressed': 'false',
    title: 'Your trips, account and admin',
    onclick: () => {
      showSettings = !showSettings;
      showBest = false;
      if (state.panel.minimised) setPanel({ minimised: false });
      render();
    },
  }, '⚙');
  const head = h('div', { class: 'head' },
    h('span', { class: 'title' }, '🌎 FOREIGN STOCK ADVISOR'),
    settingsBtn, minBtn, closeBtn);
  const panel = h('section', { class: 'panel', role: 'dialog', 'aria-label': 'Foreign Stock Advisor' }, head, body);
  root.append(panel, launcher);

  function setPanel(patch) {
    state = prefs.update({ panel: patch });
    applyPanelState();
    if (!state.panel.closed && !state.panel.minimised) refresh();
  }

  function applyPanelState() {
    const p = state.panel;
    panel.classList.toggle('hidden', p.closed);
    launcher.classList.toggle('hidden', !p.closed);
    body.classList.toggle('hidden', p.minimised);
    minBtn.textContent = p.minimised ? '+' : '–';
    minBtn.setAttribute('aria-label', p.minimised ? 'Expand' : 'Minimise');
    panel.classList.toggle('min', p.minimised);
    panel.style.width = `${p.width}px`;
    // Height only when the player has chosen one, and never while minimised (just the header then).
    panel.style.height = !p.minimised && p.height ? `${Math.min(p.height, window.innerHeight - 16)}px` : '';
    const { x, y } = clampToViewport(p.x, p.y);
    panel.style.left = `${x}px`;
    panel.style.top = `${y}px`;
  }

  function clampToViewport(x, y) {
    const w = panel.offsetWidth || state.panel.width;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const dx = x ?? vw - w - 16;
    const dy = y ?? 80;
    return {
      x: Math.min(Math.max(0, dx), Math.max(0, vw - w)),
      y: Math.min(Math.max(0, dy), Math.max(0, vh - 40)),
    };
  }

  // Drag via pointer events so it works with mouse and touch.
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const start = { px: e.clientX, py: e.clientY, x: panel.offsetLeft, y: panel.offsetTop };
    head.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const { x, y } = clampToViewport(start.x + ev.clientX - start.px, start.y + ev.clientY - start.py);
      panel.style.left = `${x}px`;
      panel.style.top = `${y}px`;
    };
    const up = () => {
      head.removeEventListener('pointermove', move);
      head.removeEventListener('pointerup', up);
      setPanel({ x: panel.offsetLeft, y: panel.offsetTop });
    };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
  });

  // Persist size after the player drags the resize corner. Width always; height only when an
  // inline height exists — the browser sets one when the player drags vertically (or we restored a
  // saved one). Content growing/shrinking changes offsetHeight too, and must NOT lock the height.
  new ResizeObserver(() => {
    if (state.panel.closed) return;
    const patch = {};
    const w = Math.round(panel.offsetWidth);
    if (w > 0 && w !== state.panel.width) patch.width = w;
    // Skip heights the screen forced (max-height: 100vh - 16px): seen when the browser window was
    // briefly 408px tall — the squeezed 392px got saved and the panel stayed small afterwards.
    if (!state.panel.minimised && panel.style.height) {
      const hgt = Math.round(panel.offsetHeight);
      const squeezed = hgt >= window.innerHeight - 17;
      if (hgt > 0 && !squeezed && hgt !== state.panel.height) patch.height = hgt;
    }
    if (Object.keys(patch).length) state = prefs.update({ panel: patch });
  }).observe(panel);

  window.addEventListener('resize', applyPanelState);

  function controls(lockedTo) {
    const methodSel = h('select', { 'aria-label': 'Travel method', onchange: (e) => { state = prefs.update({ travelMethod: e.target.value }); render(); } },
      Object.entries(TRAVEL_METHODS).map(([k, m]) => h('option', { value: k, selected: k === state.travelMethod }, m.label)));
    methodSel.value = state.travelMethod;
    // Flying abroad: only the country you land in matters, so no country picker until you land.
    if (lockedTo) {
      return h('div', { class: 'row' }, h('span', { class: 'flag-slot' }, flagEl(lockedTo, 20)),
        h('span', { class: 'locked-dest' }, getDestination(lockedTo)?.name ?? lockedTo), methodSel);
    }
    const destSel = h('select', { 'aria-label': 'Destination', onchange: (e) => { state = prefs.update({ destinationId: e.target.value }); country = null; detail = null; refresh(); } },
      // <option> can't hold images, so the flag sits next to the select instead of emoji letters.
      DESTINATIONS.map((d) => h('option', { value: d.id, selected: d.id === state.destinationId }, d.name)));
    // Set the chosen value explicitly too: some DOM implementations (seen in happy-dom) pick the
    // wrong option from the "selected" attribute alone.
    destSel.value = state.destinationId;
    return h('div', { class: 'row' }, h('span', { class: 'flag-slot' }, flagEl(state.destinationId, 20)), destSel, methodSel);
  }

  function accountSection() {
    if (!api) return null;
    // Re-renders rebuild this node, so carry the open/closed state across them.
    // A re-rendered <details open> fires "toggle" by itself, so only react to real changes.
    const wrap = h('details', { open: accountOpen, ontoggle: (e) => { if (e.target.open !== accountOpen) accountOpen = e.target.open; } }, h('summary', {}, auth.status === 'signed_in' ? `👤 Signed in as ${auth.user.tornUserId}` : '👤 Account'));
    // Honest about PDA's storage (see services/pda.js): our sign-in token is readable by other scripts there.
    if (pda.active) wrap.append(h('div', { class: 'small warn' }, 'On Torn PDA, this script saves your settings and sign-in in torn.com\'s page storage, which other scripts you install can read. Your API key itself is never saved.'));
    if (auth.status === 'signed_in') {
      wrap.append(h('div', { class: 'row' },
        h('span', { class: 'small', style: 'flex:1' }, planText(auth.user)),
        h('button', { class: 'btn secondary', onclick: signOut }, 'Sign out')));
      if (auth.user.isTester) {
        // The server decides; this only asks it to switch the tester's own subscription.
        wrap.append(h('div', { class: 'row tester' },
          h('span', { class: 'small', style: 'flex:1' }, '🧪 Tester: view as'),
          h('div', { class: 'chips', role: 'group', 'aria-label': 'Tester plan' },
            ['free', 'premium'].map((p) => h('button', {
              class: `chip${auth.user.subscriptionStatus === p ? ' on' : ''}`,
              'aria-pressed': String(auth.user.subscriptionStatus === p),
              disabled: switchingPlan,
              onclick: () => switchPlan(p),
            }, p === 'free' ? 'Free' : 'Premium')))));
      }
      if (payment) wrap.append(payBox());
      if (auth.error) wrap.append(h('div', { class: 'small error', role: 'alert' }, auth.error));
      return wrap;
    }
    const input = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Torn API key (Public Only)', 'aria-label': 'Torn API key' });
    const btn = h('button', { class: 'btn', onclick: () => signIn(input.value) }, auth.status === 'checking' ? '…' : 'Sign in');
    // Never show an empty sign-in box to someone who is signed in and just being re-checked.
    if (auth.status === 'restoring') {
      wrap.append(h('div', { class: 'small' }, auth.error ? `Checking your sign-in… (${auth.error} — retrying)` : 'Checking your sign-in…'));
      return wrap;
    }
    // Torn PDA already has the player's key: one tap instead of pasting (idea: Torn Travel Companion).
    // Still a tap, never automatic: sending a key to our server is the player's choice.
    if (pda.key) {
      wrap.append(h('button', { class: 'btn pda-sign-in', onclick: () => signIn(pda.key) }, auth.status === 'checking' ? '…' : '📱 Sign in with your Torn PDA key'));
      wrap.append(h('div', { class: 'small' }, 'No pasting: Torn PDA gives this script your key. It may have more access than we need; we only use it to confirm who you are and keep just a one-way hash. Or paste a Public Only key below.'));
    }
    wrap.append(h('div', { class: 'row' }, input, btn));
    if (auth.error) wrap.append(h('div', { class: 'small error', role: 'alert' }, auth.error));
    wrap.append(h('table', { class: 'tos' }, TOS_ROWS.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))));
    return wrap;
  }

  // "Did alerts actually reach me?" — idea from Travel Stock Alert. A blocked notification is otherwise
  // only discovered when a restock alert never shows up.
  let testAlertResult = null;
  function alertsSection() {
    if (!notify) return null;
    return h('div', { class: 'alerts-box' },
      h('div', { class: 'row' },
        h('span', { class: 'small', style: 'flex:1' }, '🔔 Alerts stay on screen until you click them; clicking brings Torn back.'),
        h('button', { class: 'btn secondary', onclick: () => {
          const ok = notify('🔔 Test alert', 'If you can see this, alerts work.', { sticky: false });
          testAlertResult = ok
            ? 'Sent. Nothing appeared? Check your browser and system notification settings (and Do Not Disturb).'
            : 'Your userscript manager does not support notifications — watch the panel instead.';
          render();
        } }, 'Send a test alert')),
      testAlertResult ? h('div', { class: 'small' }, testAlertResult) : null);
  }

  function planText(user) {
    if (user.subscriptionStatus !== 'premium') return 'Plan: Free';
    if (user.promo && Number.isFinite(user.subscriptionExpiresAt)) return `⭐ Premium — free for everyone until ${tctDateWithLocal(user.subscriptionExpiresAt)}`;
    return Number.isFinite(user.subscriptionExpiresAt) ? `⭐ Premium until ${tctDateWithLocal(user.subscriptionExpiresAt)}` : '⭐ Plan: Premium';
  }

  // Players pay by sending Xanax in Torn; the server reads the recipient's events every 5 minutes.
  function payBox() {
    const who = `${payment.recipientName} [${payment.recipientId}]`;
    const premium = auth.user.subscriptionStatus === 'premium';
    return h('div', { class: 'pay' },
      h('div', {}, premium ? '⭐ Add more Premium time' : '⭐ Get Premium'),
      h('div', { class: 'pay-price' }, `1 Xanax = ${payment.daysPerXanax} days Premium`),
      h('div', { class: 'small' }, `Every Xanax adds another ${payment.daysPerXanax} days — e.g. 6 Xanax = ${6 * payment.daysPerXanax} days.`),
      // Older servers don't send xanaxPerYear: then there is no yearly deal to show.
      payment.xanaxPerYear > 0
        ? h('div', { class: 'pay-deal' },
            `💰 Best value: ${payment.xanaxPerYear} Xanax in one send = 1 year (365 days)`,
            h('div', { class: 'small' }, `Saves about ${Math.round(365 / payment.daysPerXanax - payment.xanaxPerYear)} Xanax. Must be one send — separate sends aren't added together.`))
        : null,
      h('div', { class: 'small' },
        'Send it to ',
        h('a', { href: `https://www.torn.com/profiles.php?XID=${payment.recipientId}`, target: '_blank', rel: 'noopener' }, who),
        ' in Torn.'),
      h('div', { class: 'small warn' }, "Don't send anonymously — we can't tell who it came from."),
      h('div', { class: 'small warn' }, 'No refunds: Xanax sent is not given back, even if you stop using the script.'),
      h('div', { class: 'small' }, 'It shows up here within about 5 minutes.'),
      h('button', { class: 'btn secondary', disabled: checkingPayment, onclick: checkPayment }, checkingPayment ? 'Checking…' : 'Check now'));
  }

  async function checkPayment() {
    if (checkingPayment) return;
    checkingPayment = true;
    render();
    try {
      const res = await api.me();
      prefs.setUser(res.user);
      payment = res.payment ?? null;
      auth = { status: 'signed_in', user: res.user, error: null };
    } catch (err) {
      if (err.status === 401) {
        prefs.clearToken();
        auth = { status: 'signed_out', user: null, error: 'Your sign-in expired — please sign in again.' };
      } else auth = { ...auth, error: `Couldn't check: ${err.message}` };
    }
    checkingPayment = false;
    // Premium may have just started: reload the item so predictions appear.
    reloadDetail();
  }

  async function signIn(key) {
    const trimmed = key.trim();
    if (!/^[A-Za-z0-9]{16}$/.test(trimmed)) {
      auth = { ...auth, error: 'A Torn API key is 16 letters/numbers.' };
      return render();
    }
    auth = { status: 'checking', user: null, error: null };
    render();
    try {
      const res = await api.validateKey(trimmed);
      prefs.setToken(res.token);
      prefs.setUser(res.user);
      payment = res.payment ?? null;
      auth = { status: 'signed_in', user: res.user, error: null };
    } catch (err) {
      auth = { status: 'signed_out', user: null, error: err.message };
      return render();
    }
    reloadDetail();
  }

  function signOut() {
    prefs.clearToken();
    auth = { status: 'signed_out', user: null, error: null };
    reloadDetail();
  }

  let adminOpen = false;
  let adminSummary = null;
  let adminError = null;
  let adminLoading = false;
  let adminLoadedAt = 0;
  const ADMIN_MIN_INTERVAL_MS = 30_000; // the server serves a cached copy inside this window anyway

  function adminSection() {
    if (!api || auth.status !== 'signed_in' || !auth.user?.isAdmin) return null;
    return h('details', {
      open: adminOpen,
      ontoggle: (e) => {
        // v0.4.1 bug: each render re-created this <details open>, which fired "toggle" again, which
        // loaded, which rendered... ~10 requests/second. Only act when the open state really changes.
        if (e.target.open === adminOpen) return;
        adminOpen = e.target.open;
        if (adminOpen) loadAdmin();
      },
    },
    h('summary', {}, '📊 Admin'),
    adminError ? h('div', { class: 'small error', role: 'alert' }, adminError) : adminView(adminSummary, now()),
    h('button', { class: 'btn secondary', disabled: adminLoading, onclick: () => loadAdmin(true) }, adminLoading ? 'Loading…' : 'Refresh'));
  }

  async function loadAdmin(manual = false) {
    if (adminLoading) return;
    if (!manual && adminSummary && now() - adminLoadedAt < ADMIN_MIN_INTERVAL_MS) return;
    adminLoading = true;
    render();
    try {
      adminSummary = await api.adminSummary();
      adminLoadedAt = now();
      adminError = null;
    } catch (err) {
      adminError = `Couldn't load admin data: ${err.message}`;
    }
    adminLoading = false;
    render();
  }

  let tripsOpen = false;
  function tripsSection() {
    if (!trips) return null;
    const list = trips.entries();
    return h('details', { open: tripsOpen, ontoggle: (e) => { if (e.target.open !== tripsOpen) tripsOpen = e.target.open; } },
      h('summary', {}, `✈ Your trips${list.length ? ` (${list.length})` : ''}`),
      h('label', { class: 'row small share-trips' },
        h('input', {
          type: 'checkbox', checked: state.shareTrips !== false, 'aria-label': 'Share trip reports',
          onchange: (e) => { state = prefs.update({ shareTrips: e.target.checked }); render(); },
        }),
        ' Share trip reports (when you landed, what the shop showed, and restocks you see happen there) to help improve predictions. Needs sign-in.'),
      tripsView(list.slice(-10).reverse(), getDestination),
      list.length ? h('button', { class: 'btn secondary', onclick: () => { trips.clear(); render(); } }, 'Clear history') : null);
  }

  let switchingPlan = false;
  async function switchPlan(plan) {
    if (switchingPlan || auth.user?.subscriptionStatus === plan) return;
    switchingPlan = true;
    render();
    try {
      const res = await api.setTesterPlan(plan);
      prefs.setUser(res.user);
      auth = { status: 'signed_in', user: res.user, error: null };
    } catch (err) {
      auth = { ...auth, error: `Couldn't switch plan: ${err.message}` };
    }
    switchingPlan = false;
    reloadDetail();
  }

  /** Plan changed (sign in/out, tester switch): what the server returns for items may differ now. */
  function reloadDetail() {
    stock.invalidate({ items: true }); // Premium parts may have just unlocked: fetch the details now
    detail = null;
    render();
    loadDetail();
  }

  function selectItem(id) {
    state = prefs.update({ itemId: id });
    detail = null;
    render();
    loadDetail();
  }

  const isPremium = () => auth.status === 'signed_in' && auth.user?.subscriptionStatus === 'premium';

  function openBest() {
    showBest = true;
    render();
    loadBest();
  }

  async function loadBest() {
    try {
      allCountries = await stock.all();
    } catch (err) {
      error = err.status === 503 ? 'Collecting data — check back in a minute.' : oops(err, "Couldn't load stock");
    }
    // Free for everyone: without it every row is "not checked", so an error is shown, not hidden.
    if (stock.shelfLives) {
      try {
        const res = await stock.shelfLives();
        bestLives = new Map((res?.shelves ?? []).map((x) => [`${x.country}:${x.itemId}`, x]));
        bestLivesError = null;
      } catch (err) {
        bestLives = null;
        bestLivesError = err.message;
      }
    }
    if (isPremium() && stock.predictions) {
      try {
        const res = await stock.predictions();
        bestPredictions = new Map((res?.shelves ?? []).map((x) => [`${x.country}:${x.itemId}`, x]));
        bestPredictionsError = null;
      } catch (err) {
        bestPredictions = null;
        bestPredictionsError = err.message;
      }
    } else {
      bestPredictions = null;
      bestPredictionsError = null;
    }
    if (showBest) render();
  }

  function pickBest(row) {
    showBest = false;
    state = prefs.update({ destinationId: row.country, itemId: row.itemId });
    country = null;
    detail = null;
    refresh();
  }

  function bestSection(t) {
    const methodSel = h('select', { 'aria-label': 'Travel method', onchange: (e) => { state = prefs.update({ travelMethod: e.target.value }); render(); } },
      Object.entries(TRAVEL_METHODS).map(([k, m]) => h('option', { value: k, selected: k === state.travelMethod }, m.label)));
    methodSel.value = state.travelMethod;
    const premium = isPremium();
    return [
      h('div', { class: 'row settings-head' },
        h('button', { class: 'btn secondary', onclick: () => { showBest = false; render(); } }, '← Back'),
        h('span', { class: 'section-title' }, '✈ Best trips')),
      h('div', { class: 'row' }, methodSel),
      oopsBox(error),
      allCountries === null
        ? h('div', { class: 'status unknown' }, 'Loading…')
        : bestTripsView({
            rows: bestTrips({ countries: allCountries, predictions: premium ? bestPredictions : null, shelfLives: bestLives, method: state.travelMethod, capacity: state.capacity ?? null, now: t, flightMinutesFor, fee: feeFor(state.tripFee) }),
            feeLabel: (FEE_OPTIONS.find((o) => o.id === state.tripFee) ?? FEE_OPTIONS[0]).label.replace('10% (anonymous)', '10% anonymous fee'),
            premium,
            predictionsError: bestPredictionsError,
            livesError: bestLivesError,
            hasCapacity: Number.isInteger(state.capacity),
            methodLabel: TRAVEL_METHODS[state.travelMethod]?.label ?? state.travelMethod,
            getDestination,
            onPick: pickBest,
          }),
    ];
  }

  // ✈ In the air: shown while a flight (seen on Torn's travel page) is up, and a few minutes after.
  function inAirBox(t, selectedRow) {
    const flight = trips?.currentFlight?.();
    if (!flight) return null;
    // The comparison is for the item shown below, when it's in the country being flown to.
    const here = flight.countryId && flight.countryId === state.destinationId && selectedRow ? selectedRow : null;
    const full = here && detail?.item?.id === here.id ? detail : null;
    const check = here
      ? flightCheck({ arrivalAt: flight.arrivalAt, prediction: full?.prediction ?? null, cycle: full?.stats?.cycle ?? null, qty: here.blip ? 0 : here.qty })
      : null;
    return inAirView({ flight, destination: getDestination(flight.countryId), check, itemName: here?.name ?? null, premiumRequired: Boolean(full?.premiumRequired), now: t });
  }

  function render() {
    const t = now();
    const dest = getDestination(state.destinationId);
    const flightMinutes = flightMinutesFor(state.destinationId, state.travelMethod);
    settingsBtn.setAttribute('aria-pressed', String(showSettings));
    settingsBtn.classList.toggle('on', showSettings);
    // While flying abroad (owner, 2026-09-28): show only the landing country; Best trips (every
    // country) is closed. Flights home, or to a city we can't place yet, stay unlocked.
    const lockedTo = flyingAbroadTo(trips?.currentFlight?.(), t);
    if (lockedTo) {
      showBest = false;
      if (state.destinationId !== lockedTo) {
        state = prefs.update({ destinationId: lockedTo });
        country = null;
        detail = null;
        refresh(); // draws again with the landing country
        return;
      }
    }
    if (showBest && !showSettings) {
      body.replaceChildren(...bestSection(t).filter(Boolean));
      return;
    }
    if (showSettings) {
      body.replaceChildren(...[
        h('div', { class: 'row settings-head' },
          h('button', { class: 'btn secondary', onclick: () => { showSettings = false; render(); } }, '← Back'),
          h('span', { class: 'section-title' }, 'Settings')),
        alertsSection(),
        tripsSection(),
        accountSection(),
        adminSection(),
      ].filter(Boolean));
      return;
    }
    const selectedRow = country?.items.find((i) => i.id === state.itemId) ?? null;
    // Every render rebuilds the item list, and a new list starts scrolled to the top. Carry the
    // player's scroll position over, unless they switched country (a different list entirely).
    const oldList = body.querySelector('.list');
    const keepScroll = oldList && listShownFor === state.destinationId ? oldList.scrollTop : 0;
    listShownFor = state.destinationId;
    const recorderLate = auth.user?.isAdmin ? recorderLateMinutes(recorderLastRunAt, t) : null;
    // replaceChildren() renders null as the text "null", so drop empty slots first.
    body.replaceChildren(...[
      inAirBox(t, selectedRow),
      recorderLate !== null
        ? h('div', { class: 'recorder-down', role: 'alert' }, (({ title, text }) => `${title} — ${text}`)(recorderDownMessage(recorderLate, recorderFeedFailingSince)))
        : null,
      // Free-Premium period (server's FREE_PREMIUM_UNTIL): tell players who aren't getting it yet.
      freePremiumUntil && !isPremium()
        ? h('div', { class: 'promo', role: 'status' }, `⭐ Premium is free for everyone until ${tctDateWithLocal(freePremiumUntil)} — sign in under ⚙ → Account to turn it on.`)
        : null,
      controls(lockedTo),
      lockedTo
        ? h('div', { class: 'small' }, 'Other countries are hidden until you land.')
        : h('button', { class: 'btn secondary best-btn', onclick: openBest }, '✈ Best trips right now'),
      oopsBox(error),
      itemList({
        country,
        loading: country === null && loadingCountry,
        watched: watchedHere(),
        sort: state.sort ?? 'name',
        onSort: (s) => { state = prefs.update({ sort: s }); render(); },
        filter: state.filter ?? 'all',
        selectedId: state.itemId,
        onSelect: selectItem,
        onFilter: (f) => { state = prefs.update({ filter: f }); render(); },
        category: state.category ?? 'all',
        onCategory: (c) => { state = prefs.update({ category: c }); render(); },
        now: t,
        capacity: state.capacity ?? null,
        fee: feeFor(state.tripFee),
      }),
      // The list row already has stock + price, so show those instantly; the server fills in the rest.
      selectedRow
        ? itemDetail({
            detail, row: selectedRow, countryUpdatedAt: country.updatedAt, countryId: state.destinationId, destination: dest, flightMinutes, now: t,
            watched: watchedHere().has(selectedRow.id), onToggleWatch: () => toggleWatch(selectedRow),
            capacity: state.capacity ?? null,
            onCapacity: (c) => { state = prefs.update({ capacity: c }); render(); },
            tripFee: state.tripFee ?? 'sale',
            onTripFee: (f) => { state = prefs.update({ tripFee: f }); render(); },
          })
        : h('div', { class: 'small pad' }, 'Pick an item for price and restock details.'),
      notice ? h('div', { class: 'small warn', role: 'status' }, notice) : null,
      (state.watches ?? []).length ? h('div', { class: 'small' }, `★ Watching ${state.watches.length} item${state.watches.length === 1 ? '' : 's'} — alerts on while a Torn tab is open.`) : null,
      accuracyLine(siteAccuracy),
      // Both feed owners approved our use (2026-09-23); Prometheus asked to be credited.
      h('div', { class: 'small credit' }, 'Stock data: YATA (yata.yt) and Prometheus (prombot.co.uk). Predictions are estimates, never guarantees.',
        // Which version is installed: the first thing to ask when someone reports a problem.
        version ? h('span', { class: 'version' }, ` · v${version}`) : null),
      // Trips, account and admin live behind the ⚙ button (settings view) to keep this view short.
    ].filter(Boolean));
    const newList = body.querySelector('.list');
    if (newList) {
      watchListSize(newList);
      if (keepScroll) newList.scrollTop = keepScroll;
    }
  }

  // The list is rebuilt on every render, so re-apply the player's chosen height to each new one and
  // save it when they drag the corner. The browser only sets an inline height when the player
  // resizes (or we restored one), so an untouched list never gets a height saved for it.
  function watchListSize(list) {
    listSizeWatch?.disconnect();
    const saved = state.panel.listHeight;
    if (Number.isFinite(saved)) list.style.height = `${Math.max(LIST_MIN_HEIGHT, saved)}px`;
    listSizeWatch = new ResizeObserver(() => {
      if (!list.isConnected || !list.style.height) return;
      const hgt = Math.round(list.offsetHeight);
      if (hgt > 0 && hgt !== state.panel.listHeight) state = prefs.update({ panel: { listHeight: hgt } });
    });
    listSizeWatch.observe(list);
  }

  async function loadDetail() {
    if (!country?.items.some((i) => i.id === state.itemId)) return;
    const wanted = `${state.destinationId}:${state.itemId}`;
    try {
      const d = await stock.item(state.destinationId, state.itemId);
      // Ignore a slow answer for an item the player has already clicked away from.
      if (`${state.destinationId}:${state.itemId}` === wanted) detail = d;
    } catch (err) {
      error = oops(err, "Couldn't load item details");
    }
    render();
  }

  async function refresh() {
    loadingCountry = true;
    if (country === null) render(); // show "Loading…" straight away
    try {
      country = await stock.country(state.destinationId);
      recorderLastRunAt = await stock.recorderLastRunAt?.().catch(() => null) ?? null;
      recorderFeedFailingSince = await stock.recorderFeedFailingSince?.().catch(() => null) ?? null;
      freePremiumUntil = await stock.freePremiumUntil?.().catch(() => null) ?? null;
      error = null;
    } catch (err) {
      error = err.status === 503 ? 'Collecting data — check back in a minute.' : oops(err, "Couldn't load stock");
    }
    loadingCountry = false;
    render();
    // Redraw only if the numbers changed: every redraw rebuilds the list, and a click that lands
    // mid-redraw can be lost (seen once in testing right after page load).
    stock.accuracy?.().then((a) => {
      if (JSON.stringify(a) === JSON.stringify(siteAccuracy)) return;
      siteAccuracy = a;
      render();
    }).catch(() => {});
    await loadDetail();
  }

  const RESTORE_RETRY_MS = 30_000;
  const RESTORE_MAX_TRIES = 5;
  let restoreTries = 0;
  async function restoreSession() {
    if (!api || !prefs.getToken()) return;
    restoreTries++;
    try {
      const res = await api.me();
      prefs.setUser(res.user);
      payment = res.payment ?? null;
      auth = { status: 'signed_in', user: res.user, error: null };
    } catch (err) {
      if (err.status === 401) {
        // The server says this session is gone (expired or revoked): now they really are signed out.
        prefs.clearToken();
        auth = { status: 'signed_out', user: null, error: 'Your sign-in expired — please sign in again.' };
      } else {
        // Network hiccup or timeout: that is NOT "signed out". Keep what we know and try again.
        if (auth.status === 'restoring') auth = { ...auth, error: err.message };
        if (restoreTries < RESTORE_MAX_TRIES) setTimeout(restoreSession, RESTORE_RETRY_MS);
      }
    }
    render();
  }

  // Only our own Worker is polled, only while the panel is open and the tab is visible.
  let timer = null;
  if (autoRefresh) {
    timer = setInterval(async () => {
      if (document.visibilityState !== 'visible' || state.panel.closed || state.panel.minimised) return;
      stock.invalidate();
      // On failure refresh() below falls back to a normal read (and its error message).
      await stock.refresh?.({ reuseWithinMs: 20_000 }).catch(() => {});
      refresh();
      if (showBest) loadBest();
    }, REFRESH_MS);
  }

  applyPanelState();
  render();
  if (!state.panel.closed) refresh();
  restoreSession();

  return {
    refresh,
    /** Prefs changed outside the panel (e.g. carry limit read from Torn's page). */
    reloadPrefs: () => {
      const before = state.destinationId;
      state = prefs.load();
      if (state.destinationId !== before) {
        country = null;
        detail = null;
        refresh();
      } else render();
    },
    reloadTrips: () => render(),
    destroy: () => {
      clearInterval(timer);
      listSizeWatch?.disconnect();
      container.remove();
    },
  };
}
