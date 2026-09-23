// Floating panel. Pure DOM, rendered into a shadow root. All dynamic values go
// through textContent (never innerHTML) so nothing from the network can inject markup.

import { PANEL_CSS } from './styles.js';
import { DESTINATIONS, TRAVEL_METHODS, getDestination, flightMinutesFor } from '../config/destinations.js';
import { activeItems, getItem } from '../config/items.js';
import { formatTct, formatAge, formatDuration } from '../util/time.js';

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const fmtMoney = (n) => `$${n.toLocaleString('en-US')}`;

// Torn API ToS requires this disclosure wherever a key is requested.
const TOS_ROWS = [
  ['Data storage', 'Your Torn user ID and subscription status. Your key is stored only as a one-way hash.'],
  ['Data sharing', 'Nobody. Your data is not sold or shared.'],
  ['Purpose of use', 'Confirm who you are so your settings and any Premium access follow you.'],
  ['Key storage', 'Hashed on our server; not kept in your browser after sign-in.'],
  ['Key access level', 'Public Only is enough.'],
];

/**
 * @param {object} deps
 * @param {ReturnType<import('../storage/prefs.js').createPrefsStore>} deps.prefs
 * @param {import('../services/stockProvider.js').ForeignStockProvider} deps.provider
 * @param {ReturnType<import('../services/apiClient.js').createApiClient>|null} deps.api
 */
export function mountPanel({ prefs, provider, api, now = () => Date.now(), host = document.body }) {
  const container = h('div', { id: 'tfsfa-root' });
  const shadow = container.attachShadow({ mode: 'closed' });
  shadow.append(h('style', {}, PANEL_CSS));
  const root = h('div', { class: 'root' });
  shadow.append(root);
  host.append(container);

  let state = prefs.load();
  let auth = { status: prefs.getToken() ? 'checking' : 'signed_out', user: null, error: null };
  let accountOpen = false;

  const launcher = h('button', {
    class: 'launcher',
    title: 'Open Foreign Stock Advisor',
    'aria-label': 'Open Foreign Stock Advisor',
    onclick: () => setPanel({ closed: false, minimised: false }),
  }, '🌎');

  const body = h('div', { class: 'body' });
  const minBtn = h('button', { class: 'icon-btn', 'aria-label': 'Minimise', onclick: () => setPanel({ minimised: !state.panel.minimised }) }, '–');
  const closeBtn = h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: () => setPanel({ closed: true }) }, '×');
  const demoBadge = h('span', { class: 'badge hidden', title: 'Showing demo data, not real Torn stock' }, 'DEMO');
  const head = h('div', { class: 'head' },
    h('span', { class: 'title' }, '🌎 FOREIGN STOCK ADVISOR'),
    demoBadge, minBtn, closeBtn);
  const panel = h('section', { class: 'panel', role: 'dialog', 'aria-label': 'Foreign Stock Advisor' }, head, body);
  root.append(panel, launcher);

  function setPanel(patch) {
    state = prefs.update({ panel: patch });
    applyPanelState();
  }

  function applyPanelState() {
    const p = state.panel;
    panel.classList.toggle('hidden', p.closed);
    launcher.classList.toggle('hidden', !p.closed);
    body.classList.toggle('hidden', p.minimised);
    minBtn.textContent = p.minimised ? '+' : '–';
    minBtn.setAttribute('aria-label', p.minimised ? 'Expand' : 'Minimise');
    panel.style.width = `${p.width}px`;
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

  // Persist width after a native CSS resize.
  new ResizeObserver(() => {
    const w = Math.round(panel.offsetWidth);
    if (w > 0 && w !== state.panel.width && !state.panel.closed) state = prefs.update({ panel: { width: w } });
  }).observe(panel);

  window.addEventListener('resize', applyPanelState);

  function selectors() {
    const destSel = h('select', { 'aria-label': 'Destination', onchange: (e) => { state = prefs.update({ destinationId: e.target.value }); refresh(); } },
      DESTINATIONS.map((d) => h('option', { value: d.id, selected: d.id === state.destinationId }, `${d.flag} ${d.name}`)));
    const itemSel = h('select', { 'aria-label': 'Item', onchange: (e) => { state = prefs.update({ itemId: e.target.value }); refresh(); } },
      activeItems().map((i) => h('option', { value: i.id, selected: i.id === state.itemId }, `${i.icon} ${i.name}`)));
    const methodSel = h('select', { 'aria-label': 'Travel method', onchange: (e) => { state = prefs.update({ travelMethod: e.target.value }); refresh(); } },
      Object.entries(TRAVEL_METHODS).map(([k, m]) => h('option', { value: k, selected: k === state.travelMethod }, m.label)));
    return [h('div', { class: 'row' }, destSel, itemSel), h('div', { class: 'row' }, methodSel)];
  }

  function stockSection(obs) {
    const dest = getDestination(state.destinationId);
    const item = getItem(state.itemId);
    const headline = h('div', { class: 'headline' },
      h('span', { class: 'item' }, `${item?.icon ?? ''} ${item?.name ?? state.itemId}`.trim()),
      h('span', { class: 'dest' }, `${dest?.flag ?? ''} ${dest?.name ?? state.destinationId}`));

    const flight = h('dl', {},
      h('dt', {}, 'Your flight'), h('dd', {}, formatDuration(flightMinutesFor(state.destinationId, state.travelMethod))));

    if (!obs) {
      return [headline, h('div', { class: 'status unknown' }, 'No data yet for this item here.'), flight];
    }
    const statusClass = obs.stock > 0 ? 'in' : 'out';
    const statusText = obs.stock > 0 ? '🟢 IN STOCK' : '🔴 SOLD OUT';
    return [
      headline,
      h('dl', {},
        h('dt', {}, 'Current stock'), h('dd', {}, obs.stock.toLocaleString('en-US')),
        h('dt', {}, 'Price'), h('dd', {}, fmtMoney(obs.price)),
        h('dt', {}, 'Last observation'), h('dd', { title: formatAge(obs.observedAt, now()) }, `${formatTct(obs.observedAt)} TCT`),
        h('dt', {}, 'Source'), h('dd', {}, obs.source),
        h('dt', {}, 'Your flight'), h('dd', {}, formatDuration(flightMinutesFor(state.destinationId, state.travelMethod)))),
      h('div', { class: `status ${statusClass}` }, statusText),
    ];
  }

  function premiumSection() {
    return h('details', { class: 'premium' },
      h('summary', {}, '⭐ Restock prediction & flight planner'),
      h('div', { class: 'small' }, 'Coming later, once there is enough real data to prove the predictions work. It will add:'),
      h('ul', {}, ['Predicted restock window', 'When to start your flight', 'Confidence', 'Proven historical accuracy'].map((t) => h('li', {}, t))));
  }

  function accountSection() {
    if (!api) return null;
    // Re-renders rebuild this node, so carry the open/closed state across them.
    const wrap = h('details', { open: accountOpen, ontoggle: (e) => { accountOpen = e.target.open; } }, h('summary', {}, auth.status === 'signed_in' ? `👤 Signed in as ${auth.user.tornUserId}` : '👤 Account'));
    if (auth.status === 'signed_in') {
      wrap.append(h('div', { class: 'row' },
        h('span', { class: 'small', style: 'flex:1' }, `Plan: ${auth.user.subscriptionStatus}`),
        h('button', { class: 'btn secondary', onclick: signOut }, 'Sign out')));
      return wrap;
    }
    const input = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Torn API key (Public Only)', 'aria-label': 'Torn API key' });
    const btn = h('button', { class: 'btn', onclick: () => signIn(input.value) }, auth.status === 'checking' ? '…' : 'Sign in');
    wrap.append(h('div', { class: 'row' }, input, btn));
    if (auth.error) wrap.append(h('div', { class: 'small error', role: 'alert' }, auth.error));
    wrap.append(h('table', { class: 'tos' }, TOS_ROWS.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))));
    return wrap;
  }

  async function signIn(key) {
    const trimmed = key.trim();
    if (!/^[A-Za-z0-9]{16}$/.test(trimmed)) {
      auth = { ...auth, error: 'A Torn API key is 16 letters/numbers.' };
      return render(lastObs);
    }
    auth = { status: 'checking', user: null, error: null };
    render(lastObs);
    try {
      const res = await api.validateKey(trimmed);
      prefs.setToken(res.token);
      auth = { status: 'signed_in', user: res.user, error: null };
    } catch (err) {
      auth = { status: 'signed_out', user: null, error: err.message };
    }
    render(lastObs);
  }

  function signOut() {
    prefs.clearToken();
    auth = { status: 'signed_out', user: null, error: null };
    render(lastObs);
  }

  let lastObs = null;
  function render(obs) {
    lastObs = obs;
    demoBadge.classList.toggle('hidden', obs?.source !== 'mock');
    body.replaceChildren(...selectors(), ...stockSection(obs), premiumSection(), accountSection());
  }

  async function refresh() {
    try {
      render(await provider.getCurrentStock(state.destinationId, state.itemId));
    } catch (err) {
      body.replaceChildren(...selectors(), h('div', { class: 'status unknown', role: 'alert' }, `Couldn't load stock: ${err.message}`));
    }
  }

  async function restoreSession() {
    if (!api || auth.status !== 'checking') return;
    try {
      const res = await api.me();
      auth = { status: 'signed_in', user: res.user, error: null };
    } catch (err) {
      if (err.status === 401) prefs.clearToken();
      auth = { status: 'signed_out', user: null, error: err.status === 401 ? null : err.message };
    }
    render(lastObs);
  }

  applyPanelState();
  refresh();
  restoreSession();

  return { refresh, destroy: () => container.remove() };
}
