// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { mountPanel } from '../src/ui/panel.js';
import { createPrefsStore } from '../src/storage/prefs.js';
import { bestInStockId, adminView, inAirView } from '../src/ui/views.js';

// Shadow root is closed in production; open it here so tests can inspect it.
const realAttach = Element.prototype.attachShadow;
let lastShadow;
Element.prototype.attachShadow = function (opts) {
  lastShadow = realAttach.call(this, { ...opts, mode: 'open' });
  return lastShadow;
};
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} };

function memStorage() {
  const m = new Map();
  return { get: (k, d) => (m.has(k) ? m.get(k) : d), set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
const MIN = 60_000;
const NOW = Date.UTC(2026, 8, 23, 3, 0);

const JAPAN = {
  id: 'jap',
  updatedAt: NOW - 2 * MIN,
  stale: false,
  items: [
    { id: 8, name: 'Axe', qty: 5, price: 4200 },
    { id: 206, name: 'Xanax', qty: 0, price: 830000 },
  ],
};

// Restock ~12:43 TCT; Japan standard flight 3h33m (Torn, 2026-09-23) -> leave 09:11 to land 12:44 (1 min after).
function xanaxDetail(overrides = {}) {
  const optimal = Date.UTC(2026, 8, 23, 12, 43);
  return {
    country: 'jap',
    item: { id: 206, name: 'Xanax' },
    current: { qty: 0, price: 830000, seenAt: NOW - 2 * MIN, stale: false },
    price: { current: 830000, currentAt: NOW - 2 * MIN, estimate: 831000, low: 829000, high: 833000, sampleSize: 20, stale: false },
    prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 10 * MIN, latest: optimal + 10 * MIN, sampleSize: 30 },
    beta: true,
    stats: { restocksSeen: 30, lastRestockAt: NOW - 5 * 60 * MIN, medianEmptyMinutes: 120, historyDays: 30 },
    ...overrides,
  };
}

function fakeStock({ country = JAPAN, detail = xanaxDetail(), countryError = null } = {}) {
  return {
    country: vi.fn(async () => { if (countryError) throw countryError; return country; }),
    item: vi.fn(async () => detail),
    invalidate: vi.fn(),
  };
}

const text = () => lastShadow.textContent;
const button = (label) => [...lastShadow.querySelectorAll('button')].find((b) => b.textContent.includes(label));
// Trips, account and admin live behind the ⚙ settings button.
const openSettings = () => lastShadow.querySelector('[aria-label="Settings"]').click();
const backToMain = () => button('← Back').click();

describe('panel', () => {
  let prefs;
  beforeEach(() => {
    document.body.innerHTML = '';
    prefs = createPrefsStore(memStorage());
  });

  const mount = (stock, extra = {}) => mountPanel({ prefs, stock, api: null, now: () => NOW, autoRefresh: false, ...extra });

  it('lists every item in the country with stock and price', async () => {
    mount(fakeStock());
    await flush();
    expect(text()).toContain('Axe');
    expect(text()).toContain('$4,200');
    expect(text()).toContain('SOLD OUT');
    expect(text()).toContain('Updated 2m ago');
  });

  it('says the chance of stock if you land 5 min after the restock (the fallback aim), from how long recent restocks lasted', async () => {
    // Newest first in the text; the newest life (1 min) did not last past +5 and weighs the most.
    mount(fakeStock({ detail: xanaxDetail({ stats: { ...xanaxDetail().stats, shelfLives: [15, 12, 5, 6, 1] } }) }));
    await flush();
    expect(text()).toMatch(/Chance of stock if you land 5 min after the restock: \d+%/);
    expect(text()).toContain('(stock lasted 1, 6, 5, 12, 15 min after the last restocks, newest first)');
    expect(text()).not.toContain('Chance of stock if you land 5 min after the restock: 100%');
  });

  it('in stock now: the chance there is still some when you land if you leave now', async () => {
    const inStock = { ...JAPAN, items: [JAPAN.items[0], { id: 206, name: 'Xanax', qty: 900, price: 830000 }] };
    const detail = xanaxDetail({
      current: { qty: 900, price: 830000, seenAt: NOW - MIN, stale: false },
      prediction: null,
      stats: { ...xanaxDetail().stats, lastRestockAt: NOW - 10 * MIN, shelfLives: [300, 300, 300, 300, 300] },
    });
    mount(fakeStock({ country: inStock, detail }));
    await flush();
    expect(text()).toContain('Chance of stock if you leave now: 100%');
  });

  it('says how often the item is in stock, in red when it is rarely there', async () => {
    mount(fakeStock({ detail: xanaxDetail({ stats: { ...xanaxDetail().stats, inStock: { share: 0.08, cycles: 12 } } }) }));
    await flush();
    expect(text()).toContain('In stock8% of the time (last 12 restocks)');
    expect(lastShadow.querySelector('.rare')?.textContent).toBe('8% of the time (last 12 restocks)');
  });

  it('shows no chance line without enough history (fewer than 5 restocks)', async () => {
    mount(fakeStock({ detail: xanaxDetail({ stats: { ...xanaxDetail().stats, shelfLives: [5, 5] } }) }));
    await flush();
    expect(text()).not.toContain('Chance of stock');
  });

  it('shows the selected item: price estimate, approximate restock, and when to leave', async () => {
    mount(fakeStock());
    await flush();
    expect(text()).toContain('Est. price on arrival$831,000');
    expect(text()).toContain('Predicted restock: approximately 12:43 TCT');
    expect(text()).toContain('Restock likely between: 12:33 – 12:53 TCT');
    expect(text()).toContain('WAIT');
    expect(text()).toContain('Leave at 09:15 TCT'); // no measured aim: the +5 fallback
    expect(text()).toContain('Leave between 09:11 – 09:15 TCT to land 1–5 min after the restock.');
    expect(text()).toContain('BETA');
    // Product rule: never promise.
    expect(text()).not.toMatch(/WILL (spawn|restock)/i);
  });

  it("uses the shelf's measured landing aim for Leave at, and says why (owner 2026-09-29)", async () => {
    const base = xanaxDetail();
    mount(fakeStock({ detail: { ...base, prediction: { ...base.prediction, aim: { minutes: 3, chance: 0.58, cases: 40 } } } }));
    await flush();
    expect(text()).toContain('🎯 Aiming to land 3 min after the restock: that found stock 58% of the time in 40 past guesses here.');
    expect(text()).toContain('Leave at 09:13 TCT'); // 2 min earlier than the +5 fallback
    expect(text()).toContain('to land 1–4 min after the restock.');
  });

  it('says when the server moved the guess by the shelf usual miss', async () => {
    const base = xanaxDetail();
    mount(fakeStock({ detail: { ...base, prediction: { ...base.prediction, biasShiftMs: -6 * MIN } } }));
    await flush();
    expect(text()).toContain('Moved 6 min earlier: restocks here have been coming early.');
    document.body.innerHTML = '';
    mount(fakeStock());
    await flush();
    expect(text()).not.toContain('Moved ');
  });

  it('recomputes the departure time when the travel method changes', async () => {
    mount(fakeStock());
    await flush();
    const sel = lastShadow.querySelector('[aria-label="Travel method"]');
    sel.value = 'business'; // 213 * 0.3 = 64 min
    sel.dispatchEvent(new Event('change'));
    expect(text()).toContain('Leave at 11:44 TCT');
  });

  it('says "not enough history" instead of guessing', async () => {
    mount(fakeStock({ detail: xanaxDetail({ prediction: null, stats: { restocksSeen: 1, historyDays: 30 } }) }));
    await flush();
    expect(text()).toContain('Not enough history yet to predict (1 restocks seen');
    expect(text()).toContain('LOW CONFIDENCE');
    expect(text()).not.toContain('Leave at');
  });

  it('switching to an in-stock item shows IN STOCK, not a restock plan', async () => {
    const stock = fakeStock();
    stock.item.mockResolvedValue({ ...xanaxDetail(), item: { id: 8, name: 'Axe' }, current: { qty: 5, price: 4200, seenAt: NOW, stale: false } });
    mount(stock);
    await flush();
    button('Axe').click();
    await flush();
    expect(stock.item).toHaveBeenLastCalledWith('jap', 8);
    expect(text()).toContain('IN STOCK NOW');
    expect(text()).toContain('it may sell out');
    expect(text()).not.toContain('Confidence:');
  });

  it('keeps the list where the player scrolled when the panel updates', async () => {
    const handle = mount(fakeStock());
    await flush();
    lastShadow.querySelector('.list').scrollTop = 120;
    button('Axe').click(); // re-renders twice: on click, and when the item details arrive
    await flush();
    expect(lastShadow.querySelector('.list').scrollTop).toBe(120);
    await handle.refresh(); // the 30 s refresh re-renders too
    expect(lastShadow.querySelector('.list').scrollTop).toBe(120);
  });

  it('re-reads stock every 30 s with a fresh copy (no browser cache)', async () => {
    vi.useFakeTimers();
    try {
      const stock = { ...fakeStock(), refresh: vi.fn(async () => {}) };
      mount(stock, { autoRefresh: true });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(stock.refresh).toHaveBeenCalledWith({ reuseWithinMs: 20_000 });
      expect(stock.country.mock.calls.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a different country\'s list at the top', async () => {
    mount(fakeStock());
    await flush();
    lastShadow.querySelector('.list').scrollTop = 120;
    const sel = lastShadow.querySelector('[aria-label="Destination"]');
    sel.value = 'can';
    sel.dispatchEvent(new Event('change'));
    await flush();
    expect(lastShadow.querySelector('.list').scrollTop).toBe(0);
  });

  it('filters sold-out / in-stock items', async () => {
    mount(fakeStock());
    await flush();
    button('In stock').click();
    const rows = () => [...lastShadow.querySelectorAll('.item-row')].map((r) => r.querySelector('.name').textContent);
    expect(rows()).toEqual(['Axe']);
    button('Sold out').click();
    expect(rows()).toEqual(['Xanax']);
    expect(prefs.load().filter).toBe('out');
  });

  it('shows a friendly message while the server is still collecting', async () => {
    mount(fakeStock({ countryError: Object.assign(new Error('x'), { status: 503 }) }));
    await flush();
    expect(text()).toContain('Collecting data');
  });

  it('everything is free (owner 2026-10-07): no Premium, plan, tester or payment wording anywhere', async () => {
    prefs.setToken('tok');
    // What a v0.26 server sends: old plan fields kept only for older scripts, plus a stray payment box.
    const user = { tornUserId: 3954550, subscriptionStatus: 'premium', subscriptionExpiresAt: null, promo: false, isTester: true, isAdmin: false };
    mount(fakeStock(), { api: { validateKey: vi.fn(), me: vi.fn(async () => ({ user, payment: { recipientId: 1, recipientName: 'X', daysPerXanax: 15 } })) } });
    await flush();
    expect(text()).toContain('Predicted restock: approximately');
    openSettings();
    expect(text()).toContain('Every feature is free.');
    for (const gone of ['Premium', 'Plan:', 'Tester', 'Xanax =', 'Send it to']) expect(text()).not.toContain(gone);
  });

  it('shows real flag images instead of emoji letters', async () => {
    mount(fakeStock());
    await flush();
    expect(lastShadow.querySelectorAll('svg.flag').length).toBeGreaterThanOrEqual(2); // next to select + in the detail
    // No regional-indicator emoji anywhere (those render as "JP", "GB" on Windows).
    expect(text()).not.toMatch(/[\u{1F1E6}-\u{1F1FF}]/u);
  });

  it('shows measured accuracy only once enough predictions were checked', async () => {
    const acc = (scored) => xanaxDetail({ accuracy: { scored, within5m: 0.89, medianErrorMinutes: 2.1 } });
    mount(fakeStock({ detail: acc(4) }));
    await flush();
    expect(text()).not.toContain('Historical accuracy');
    document.body.innerHTML = '';
    mount(fakeStock({ detail: acc(40) }));
    await flush();
    expect(text()).toContain('Historical accuracy here: 89% within ±5 min (40 predictions checked');
  });

  it('explains when a shelf was already empty before we started watching', async () => {
    mount(fakeStock({ detail: xanaxDetail({ prediction: null, stats: { restocksSeen: 3, sellOutSeen: false } }) }));
    await flush();
    expect(text()).toContain('already empty when we started watching');
  });

  it('warns admins (only) at the top when the stock recorder has stopped', async () => {
    const stock = { ...fakeStock(), recorderLastRunAt: vi.fn(async () => NOW - 12 * MIN) };
    const as = (isAdmin) => ({ validateKey: vi.fn(), me: vi.fn(async () => ({ user: { tornUserId: 1, isAdmin } })) });
    prefs.setToken('tok');
    mount(stock, { api: as(true) });
    await flush();
    expect(lastShadow.querySelector('.recorder-down')?.textContent).toBe('⚠️ Stock recorder stopped — Last recorded 12 min ago. Fix: in the worker folder run "npx wrangler triggers deploy".');

    document.body.innerHTML = ''; // YATA failing, not our cron: no redeploy advice up front
    mount({ ...stock, recorderFeedFailingSince: vi.fn(async () => NOW - 11 * MIN) }, { api: as(true) });
    await flush();
    expect(lastShadow.querySelector('.recorder-down')?.textContent).toMatch(/^⚠️ YATA feed not answering — No new stock for 12 min: YATA has been failing since \d\d:\d\d TCT\. Nothing to do/);

    document.body.innerHTML = '';
    mount(stock, { api: as(false) });
    await flush();
    expect(lastShadow.querySelector('.recorder-down')).toBeNull();

    document.body.innerHTML = '';
    stock.recorderLastRunAt.mockResolvedValue(NOW - MIN); // running fine
    mount(stock, { api: as(true) });
    await flush();
    expect(lastShadow.querySelector('.recorder-down')).toBeNull();
  });

  it('marks a stopped recorder in red in the admin dashboard', () => {
    const base = { users: { total: 1 }, data: { restocksToday: 0, feedRowsRecorded: 0, shelvesWithHistory: { atLeast1: 0, atLeast5: 0, atLeast20: 0 } }, predictions: {}, accuracy: [], xanaxAccuracy: [], health: { open: {}, events: [] } };
    const row = (provider, agoMin) => ({ provider, lastRunAt: NOW - agoMin * MIN, writesToday: 0, capped: false, shelves: 1, emptyNow: 0 });
    const el = adminView({ ...base, recorder: [row('yata', 8), row('prometheus', 18)] }, NOW);
    const lines = [...el.querySelectorAll('.small')].filter((d) => /last run/.test(d.textContent));
    expect(lines[0].className).toContain('error'); // YATA: every minute, 8 min is a stop
    expect(lines[0].textContent.startsWith('⚠️ STOPPED? yata:')).toBe(true);
    expect(lines[1].className).not.toContain('error'); // Prometheus: every 15 min, 18 min is normal
    const stuck = adminView({ ...base, recorder: [row('prometheus', 25)] }, NOW);
    expect([...stuck.querySelectorAll('.small')].find((d) => /last run/.test(d.textContent)).className).toContain('error');
  });

  it('admin: lists unused restock sightings and flags possible missed restocks', () => {
    const base = { users: { total: 1 }, data: { restocksToday: 0, feedRowsRecorded: 0, shelvesWithHistory: { atLeast1: 0, atLeast5: 0, atLeast20: 0 } }, predictions: {}, accuracy: [], xanaxAccuracy: [], health: { open: {}, events: [] }, recorder: [] };
    const row = (kind, extra = {}) => ({ country: 'jap', itemId: 206, name: 'Xanax', emptyAt: NOW - 60 * MIN, stockedAt: NOW - 59 * MIN, qty: 900, tornUserId: 555, verdict: { kind, ...extra } });
    const sightings = { total: 5, used: 2, unused: 3, newestUnused: [row('waiting'), row('no-feed-restock', { nearestMin: 140 }), row('near-feed', { offMin: 6 })] };
    const el = adminView({ ...base, sightings }, NOW);
    expect(el.textContent).toContain('5 from players (last 28 days) · 2 sharpened a restock time · 3 unused');
    const rows = [...el.querySelectorAll('.sightings tr')].slice(1);
    expect(rows[0].textContent).toContain('Japan · Xanax');
    expect(rows[0].textContent).toContain('waiting for the feed');
    expect(rows[1].className).toBe('warn');
    expect(rows[1].textContent).toContain('⚠️ no feed restock nearby (closest 2h 20m): missed restock?');
    expect(rows[2].textContent).toContain('feed restock 6 min away');
    expect(adminView({ ...base, sightings: { total: 0, used: 0, unused: 0, newestUnused: [] } }, NOW).textContent).toContain('No unused sightings.');
  });

  it('admin: compares Item Market averages with Torn market values', () => {
    const base = { users: { total: 1 }, data: { restocksToday: 0, feedRowsRecorded: 0, shelvesWithHistory: { atLeast1: 0, atLeast5: 0, atLeast20: 0 } }, predictions: {}, accuracy: [], xanaxAccuracy: [], health: { open: {}, events: [] }, recorder: [] };
    const market = { fetchedAt: NOW - 20 * MIN, items: 90, error: null, avgError: null, averages: [{ id: 206, name: 'Xanax', average: 861000, marketValue: 840000, at: NOW }] };
    const el = adminView({ ...base, market }, NOW);
    expect(el.textContent).toContain('Market prices');
    expect(el.textContent).toContain('Xanax$861,000$840,000+3%');
  });

  it('shows the admin dashboard only to admins, loaded from the server', async () => {
    prefs.setToken('tok');
    const summary = {
      users: { total: 6 },
      recorder: [{ provider: 'yata', lastRunAt: NOW - MIN, writesToday: 12000, capped: false, shelves: 227, emptyNow: 80 }],
      data: { restocksToday: 300, feedRowsRecorded: 5000, shelvesWithHistory: { atLeast1: 60, atLeast5: 20, atLeast20: 2 } },
      predictions: { open: 40, scored: 120, unverifiable: 3 },
      accuracy: [{ model: 'empty-conditional', scored: 120, within2m: 0.5, within5m: 0.8, within10m: 0.9, within15m: 0.95, medianErrorMinutes: 2 }],
      xanaxAccuracy: [],
      health: { open: {}, events: [] },
    };
    const api = {
      validateKey: vi.fn(),
      me: vi.fn(async () => ({ user: { tornUserId: 3954550, isAdmin: true } })),
      adminSummary: vi.fn(async () => summary),
    };
    mount(fakeStock(), { api });
    await flush();
    openSettings();
    const admin = [...lastShadow.querySelectorAll('details')].find((d) => d.textContent.includes('📊 Admin'));
    expect(admin).toBeTruthy();
    admin.open = true;
    admin.dispatchEvent(new Event('toggle'));
    await flush();
    expect(api.adminSummary).toHaveBeenCalled();
    expect(text()).toContain('6 players used it in the last 30 days');
    expect(text()).toContain('✅ No problems');
    expect(text()).toContain('80%');

    document.body.innerHTML = '';
    const notAdmin = { ...api, me: vi.fn(async () => ({ user: { tornUserId: 1, isAdmin: false } })) };
    mount(fakeStock(), { api: notAdmin });
    await flush();
    openSettings();
    expect(text()).not.toContain('📊 Admin');
  });

  it('does not re-load the admin dashboard in a loop (v0.4.1 bug)', async () => {
    prefs.setToken('tok');
    const api = {
      validateKey: vi.fn(),
      me: vi.fn(async () => ({ user: { tornUserId: 3954550, isAdmin: true } })),
      adminSummary: vi.fn(async () => ({ users: { total: 1 }, recorder: [], data: { restocksToday: 0, feedRowsRecorded: 0, shelvesWithHistory: { atLeast1: 0, atLeast5: 0, atLeast20: 0 } }, predictions: {}, accuracy: [], xanaxAccuracy: [], health: { open: {}, events: [] } })),
    };
    mount(fakeStock(), { api });
    await flush();
    openSettings();
    const adminDetails = () => [...lastShadow.querySelectorAll('details')].find((d) => d.textContent.includes('📊 Admin'));
    const a = adminDetails();
    a.open = true;
    a.dispatchEvent(new Event('toggle'));
    await flush();
    // Browsers fire "toggle" on a freshly rendered <details open>; simulate that a few times.
    for (let i = 0; i < 5; i++) {
      adminDetails().dispatchEvent(new Event('toggle'));
      await flush();
    }
    expect(api.adminSummary).toHaveBeenCalledTimes(1);
  });

  it('shows stock and price instantly while the item details are still loading', async () => {
    const stock = fakeStock();
    let release;
    stock.item.mockImplementation(() => new Promise((r) => { release = () => r(xanaxDetail()); }));
    mount(stock);
    await flush();
    expect(text()).toContain('Stock nowSold out');
    expect(text()).toContain('Price now$830,000');
    expect(text()).toContain('Loading price estimate and restock details');
    expect(text()).not.toContain('Pick an item above');
    release();
    await flush();
    expect(text()).toContain('Est. price on arrival$831,000');
    expect(text()).not.toContain('Loading price estimate');
  });

  it('says Loading… (not "no data") while the list is on its way', async () => {
    const stock = fakeStock();
    stock.country.mockImplementation(() => new Promise(() => {})); // never answers
    mount(stock);
    await flush();
    expect(text()).toContain('Loading…');
    expect(text()).not.toContain('No data for this country yet');
  });

  describe('staying signed in across pages', () => {
    const me = { tornUserId: 3954550, isAdmin: false };
    const keyInput = () => lastShadow.querySelector('input[type=password]');

    it('Torn PDA: one tap signs in with the key PDA gave the script (still a tap, never automatic)', async () => {
      const api = { validateKey: vi.fn(async () => ({ token: 'sess', user: me })), me: vi.fn() };
      mount(fakeStock(), { api, pda: { key: 'PDAKEY0000000001', active: true } });
      await flush();
      openSettings();
      expect(api.validateKey).not.toHaveBeenCalled();
      expect(text()).toContain('other scripts you install can read');
      button('Sign in with your Torn PDA key').click();
      await flush();
      expect(api.validateKey).toHaveBeenCalledWith('PDAKEY0000000001');
      expect(text()).toContain('Signed in as 3954550');
    });

    it('Settings has a test alert button that says whether the alert could be sent', async () => {
      const notify = vi.fn(() => true);
      mount(fakeStock(), { api: { validateKey: vi.fn(), me: vi.fn() }, notify });
      await flush();
      openSettings();
      button('Send a test alert').click();
      expect(notify).toHaveBeenCalledWith('🔔 Test alert', 'If you can see this, alerts work.', { sticky: false });
      expect(text()).toContain('Nothing appeared? Check your browser and system notification settings');
      notify.mockReturnValue(false);
      button('Send a test alert').click();
      expect(text()).toContain('does not support notifications');
    });

    // legal-and-accessible check (2026-12-09): a visible label (not just a placeholder) and the full privacy notice.
    it('sign-in box has a visible key label and links the privacy notice', async () => {
      mount(fakeStock(), { api: { validateKey: vi.fn(), me: vi.fn() } });
      await flush();
      openSettings();
      const label = lastShadow.querySelector('label[for="tfsfa-api-key"]');
      expect(label.textContent).toBe('Torn API key (Public Only)');
      expect(lastShadow.getElementById('tfsfa-api-key').type).toBe('password');
      const link = [...lastShadow.querySelectorAll('a')].find((a) => a.textContent.includes('privacy notice'));
      expect(link.getAttribute('href')).toBe('https://github.com/ZuluBax/Foreign-stock-advisor/blob/main/docs/PRIVACY.md');
      expect(link.getAttribute('rel')).toContain('noopener');
      expect(link.textContent).toContain('new tab');
    });

    it('outside Torn PDA: no PDA button and no PDA storage warning', async () => {
      mount(fakeStock(), { api: { validateKey: vi.fn(), me: vi.fn() } });
      await flush();
      openSettings();
      expect(button('Torn PDA key')).toBeUndefined();
      expect(text()).not.toContain('other scripts you install can read');
    });

    it('after signing in, a new page shows "Signed in" straight away (the bug report)', async () => {
      const api = { validateKey: vi.fn(async () => ({ token: 'sess', user: me })), me: vi.fn(() => new Promise(() => {})) };
      mount(fakeStock(), { api });
      await flush();
      openSettings();
      keyInput().value = 'ABCDEFGH12345678';
      button('Sign in').click();
      await flush();
      // "Go to another page": a brand-new panel with the same storage; the server check never answers.
      document.body.innerHTML = '';
      mount(fakeStock(), { api });
      await flush();
      openSettings();
      expect(text()).toContain('Signed in as 3954550');
      expect(keyInput()).toBeNull();
      expect(api.me).toHaveBeenCalled(); // still re-checked in the background
    });

    it('stays signed in when the background check fails for a non-auth reason', async () => {
      prefs.setToken('tok');
      prefs.setUser(me);
      const api = { validateKey: vi.fn(), me: vi.fn(async () => { throw Object.assign(new Error('Request timed out'), { status: 0 }); }) };
      mount(fakeStock(), { api });
      await flush();
      openSettings();
      expect(text()).toContain('Signed in as 3954550');
      expect(prefs.getToken()).toBe('tok');
    });

    it('signs out only when the server says the session is gone (401)', async () => {
      prefs.setToken('tok');
      prefs.setUser(me);
      const api = { validateKey: vi.fn(), me: vi.fn(async () => { throw Object.assign(new Error('Session expired'), { status: 401 }); }) };
      mount(fakeStock(), { api });
      await flush();
      openSettings();
      expect(text()).toContain('sign-in expired');
      expect(keyInput()).not.toBeNull();
      expect(prefs.getToken()).toBeNull();
      expect(prefs.getUser()).toBeNull();
    });

    it('shows "Checking your sign-in…" (not the key box) for older installs without a saved user', async () => {
      prefs.setToken('tok');
      let answer;
      const api = { validateKey: vi.fn(), me: vi.fn(() => new Promise((r) => { answer = r; })) };
      mount(fakeStock(), { api });
      await flush();
      openSettings();
      const account = [...lastShadow.querySelectorAll('details')].find((d) => d.textContent.includes('Account'));
      account.open = true;
      account.dispatchEvent(new Event('toggle'));
      expect(text()).toContain('Checking your sign-in');
      expect(keyInput()).toBeNull();
      answer({ user: me });
      await flush();
      expect(text()).toContain('Signed in as 3954550');
      expect(prefs.getUser()).toMatchObject({ tornUserId: 3954550 });
    });
  });

  describe('watching items', () => {
    it('☆ Watch adds the item to the watch list, stars it in the list, and ★ removes it', async () => {
      mount(fakeStock());
      await flush();
      button('☆ Watch').click();
      expect(prefs.load().watches).toEqual([{ country: 'jap', itemId: 206, name: 'Xanax' }]);
      expect(text()).toContain('★ Watching');
      expect(text()).toContain('Watching 1 item');
      const xanaxRow = [...lastShadow.querySelectorAll('.item-row')].find((r) => r.textContent.includes('Xanax'));
      expect(xanaxRow.querySelector('.star')).not.toBeNull();
      button('★ Watching').click();
      expect(prefs.load().watches).toEqual([]);
    });

    it('stops at the watch limit and says why', async () => {
      prefs.update({ watches: Array.from({ length: 10 }, (_, i) => ({ country: 'can', itemId: i + 1, name: 'x' })) });
      mount(fakeStock());
      await flush();
      button('☆ Watch').click();
      expect(prefs.load().watches).toHaveLength(10);
      expect(text()).toContain('up to 10 items');
    });
  });

  it('uses the server\'s measured confidence and shows why', async () => {
    mount(fakeStock({ detail: xanaxDetail({ confidence: { label: 'HIGH', reasons: ['The predicted window was right 18 of 20 times here.', 'Typical miss: 1.2 min.'], measured: true } }) }));
    await flush();
    expect(text()).toContain('Confidence: HIGH. The predicted window was right 18 of 20 times here.');
  });

  it('shows the whole-site accuracy line, ours vs the simple timer', async () => {
    const stock = fakeStock();
    stock.accuracy = vi.fn(async () => ({
      baseline: 'interval-median',
      models: [
        { model: 'empty-recent', scored: 5, within5m: 1 }, // new model, tiny sample: must not be the headline
        { model: 'empty-conditional', scored: 51, within5m: 0.78 },
        { model: 'interval-median', scored: 47, within5m: 0.4 },
      ],
    }));
    mount(stock);
    await flush();
    expect(text()).toContain('Checked so far: our predictions 78% within ±5 min (51 checked) · simple timer 40% (47)');
  });

  describe('profit', () => {
    const withMarket = {
      ...JAPAN,
      items: [
        { id: 8, name: 'Axe', qty: 5, price: 4200, marketPrice: 3000 },
        { id: 206, name: 'Xanax', qty: 0, price: 830000, marketPrice: 900000 },
        { id: 1, name: 'Unknown', qty: 3, price: 10, marketPrice: null },
      ],
    };

    it("shows the cash to take for a full load at the top of the likely price, once the carry limit is known", async () => {
      mount(fakeStock({ country: withMarket, detail: xanaxDetail({ market: { price: 900000, at: NOW } }) }));
      await flush();
      expect(text()).toContain('Cash to takeEnter how many you carry');
      const box = lastShadow.querySelector('input[aria-label="Items you carry per trip"]');
      box.value = '29';
      box.dispatchEvent(new Event('change'));
      // Likely range tops out at $833,000: 29 x $833,000 = $24,157,000, rounded up.
      expect(text()).toContain('Cash to take$24,160,000 (29 × up to $833,000)');
      expect(text()).toContain('cash on you abroad can be mugged');
    });

    it('names the Item Market average when that is the price used', async () => {
      mount(fakeStock({ country: withMarket, detail: xanaxDetail({ market: { price: 900000, source: 'itemmarket', at: NOW } }) }));
      await flush();
      expect(text()).toContain('Item Market average$900,000');
      expect(text()).toContain('Market price: recent Item Market average from Torn.');
    });

    it('shows market value, profit per item, and per trip once the player enters their carry limit', async () => {
      mount(fakeStock({ country: withMarket, detail: xanaxDetail({ market: { price: 900000, at: NOW } }) }));
      await flush();
      expect(text()).toContain('Torn market value$900,000');
      expect(text()).toContain('Profit per item+$69,000'); // 900,000 - 831,000 estimated arrival price
      expect(text()).toContain('Market values from Torn, updated hourly.');
      expect(text()).toContain('Enter how many you carry');
      const box = lastShadow.querySelector('input[aria-label="Items you carry per trip"]');
      box.value = '29';
      box.dispatchEvent(new Event('change'));
      expect(prefs.load().capacity).toBe(29);
      // Default 5% fee: ($900,000 x 0.95 - $831,000) x 29; the fees take $45,000 x 29.
      expect(text()).toContain('+$696,000 (29 items, fees −⁠$1,305,000)');
      const pick = lastShadow.querySelector('select[aria-label="Selling fee for trip profit"]');
      expect(pick.value).toBe('sale');
      pick.value = 'anon';
      pick.dispatchEvent(new Event('change'));
      expect(prefs.load().tripFee).toBe('anon');
      expect(text()).toContain('−$609,000 (29 items, fees −⁠$2,610,000)'); // anonymous: a loss
      const pick2 = lastShadow.querySelector('select[aria-label="Selling fee for trip profit"]');
      pick2.value = 'none';
      pick2.dispatchEvent(new Event('change'));
      expect(text()).toContain('+$2,001,000 (29 items)');
      expect(text()).toContain('the trip total takes off the fee you pick below');
      expect(text()).not.toContain('After 5% fee');
      expect(text()).not.toContain('Anonymous, 10% fee');
    });

    it('rejects a nonsense carry number instead of showing a made-up total', async () => {
      mount(fakeStock({ country: withMarket, detail: xanaxDetail({ market: { price: 900000, at: NOW } }) }));
      await flush();
      const box = lastShadow.querySelector('input[aria-label="Items you carry per trip"]');
      box.value = '-4';
      box.dispatchEvent(new Event('change'));
      expect(prefs.load().capacity).toBeNull();
      expect(text()).toContain('Enter how many you carry');
    });

    it('Sort: Profit puts the best earners first and shows profit instead of price', async () => {
      mount(fakeStock({ country: withMarket }));
      await flush();
      button('Sort: Name').click();
      const rows = [...lastShadow.querySelectorAll('.item-row')];
      expect(rows.map((r) => r.querySelector('.name').textContent)).toEqual(['Xanax', 'Axe', 'Unknown']);
      expect(rows[0].querySelector('.price').textContent).toBe('+$70,000');
      expect(rows[1].querySelector('.price').textContent).toBe('−$1,200');
      expect(rows[2].querySelector('.price').textContent).toBe('–');
      expect(prefs.load().sort).toBe('profit');
    });

    it('shows no profit section when there is no market value yet (e.g. before the key is set)', async () => {
      mount(fakeStock());
      await flush();
      expect(text()).not.toContain('Torn market value');
      expect(text()).not.toContain('Profit per');
      // The carry box stays: "Cash to take" needs it even without a market value (2026-09-25).
      expect(lastShadow.querySelector('input[aria-label="Items you carry per trip"]')).not.toBeNull();
    });
  });

  describe('item categories (owner, 2026-09-28)', () => {
    const withCategories = () => {
      const stock = fakeStock();
      const orig = stock.country;
      stock.country = vi.fn(async (id) => {
        const c = await orig(id);
        return c && { ...c, items: c.items.map((i, n) => ({ ...i, category: n === 0 ? 'drug' : 'plushie' })) };
      });
      return stock;
    };
    const rows = () => [...lastShadow.querySelectorAll('.item-row .name')].map((e) => e.textContent);

    it('shows a chip per category the country sells, and filters the list', async () => {
      mount(withCategories());
      await flush();
      const chips = [...lastShadow.querySelectorAll('.chips.cats .chip')].map((b) => b.textContent);
      expect(chips).toEqual(['All', 'Plushies', 'Drugs']); // Torn's order, only what Japan sells
      const all = rows().length;
      [...lastShadow.querySelectorAll('.chips.cats .chip')].find((b) => b.textContent === 'Drugs').click();
      await flush();
      expect(rows()).toHaveLength(1);
      expect(prefs.load().category).toBe('drug');
      expect(all).toBeGreaterThan(1);
    });

    it('shows no category chips when the server sends no categories', async () => {
      mount(fakeStock());
      await flush();
      expect(lastShadow.querySelector('.chips.cats')).toBeNull();
    });
  });

  describe('flight tracker (✈ in the air)', () => {
    const flying = (flight) => ({ entries: () => [], clear: vi.fn(), currentFlight: () => flight });
    const toJapan = (arrivalMin) => ({ type: 'flight', from: 'Torn', to: 'Tokyo', countryId: 'jap', arrivalAt: NOW + arrivalMin * MIN });

    it('shows the landing time and says green when you land just after the restock', async () => {
      const optimal = NOW + 60 * MIN;
      const detail = xanaxDetail({ prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 5 * MIN, latest: optimal + 5 * MIN, sampleSize: 30 } });
      mount(fakeStock({ detail }), { trips: flying(toJapan(63)) });
      await flush();
      const box = lastShadow.querySelector('.in-air');
      expect(box.classList.contains('ok')).toBe(true);
      expect(box.textContent).toContain('✈ Flying to Japan — landing 04:03 TCT');
      expect(box.textContent).toContain('(in 1h 3m)');
      expect(box.textContent).toContain('🟢 Xanax restock ≈ 04:00 TCT');
      expect(box.textContent).toContain('you land 3 min after it. Right on time.');
    });

    it('warns orange when you will land early, red when late', async () => {
      const optimal = NOW + 60 * MIN;
      const detail = xanaxDetail({ prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 5 * MIN, latest: optimal + 5 * MIN, sampleSize: 30 } });
      mount(fakeStock({ detail }), { trips: flying(toJapan(52)) });
      await flush();
      expect(lastShadow.querySelector('.in-air.early').textContent).toContain('you land about 8 min before it: expect to wait.');
      mount(fakeStock({ detail }), { trips: flying(toJapan(75)) });
      await flush();
      expect(lastShadow.querySelector('.in-air.late').textContent).toContain('you land about 15 min after it: it may be sold out.');
    });

    it('says when there is no restock guess yet, and asks for the Travel Agency when the city is unknown', async () => {
      mount(fakeStock({ detail: xanaxDetail({ prediction: null }) }), { trips: flying(toJapan(63)) });
      await flush();
      expect(text()).toContain('No restock guess for Xanax yet.');
      expect(text()).not.toContain('Premium');
      mount(fakeStock(), { trips: flying({ type: 'flight', from: 'Torn', to: 'Beijing', countryId: null, arrivalAt: NOW + 30 * MIN }) });
      await flush();
      expect(text()).toContain('✈ Flying to Beijing');
      expect(text()).toContain("Open Torn's Travel Agency once so the app learns which country Beijing is in.");
    });

    it('while flying abroad shows only the landing country: no country picker, no Best trips (owner, 2026-09-28)', async () => {
      prefs.update({ destinationId: 'mex' });
      mount(fakeStock(), { trips: flying(toJapan(63)) });
      await flush();
      expect(prefs.load().destinationId).toBe('jap');
      expect(lastShadow.querySelector('select[aria-label="Destination"]')).toBeNull();
      expect(lastShadow.querySelector('.locked-dest').textContent).toBe('Japan');
      expect(text()).toContain('Other countries are hidden until you land.');
      expect(text()).not.toContain('✈ Best trips right now');
    });

    it('unlocks the countries once landed, and never locks a flight home', async () => {
      mount(fakeStock(), { trips: flying(toJapan(-2)) }); // landed 2 min ago
      await flush();
      expect(lastShadow.querySelector('select[aria-label="Destination"]')).not.toBeNull();
      expect(text()).toContain('✈ Best trips right now');
      mount(fakeStock(), { trips: flying({ type: 'flight', from: 'Tokyo', to: 'Torn', countryId: 'torn', arrivalAt: NOW + 60 * MIN }) });
      await flush();
      expect(lastShadow.querySelector('select[aria-label="Destination"]')).not.toBeNull();
    });

    it('shows nothing when not flying', async () => {
      mount(fakeStock(), { trips: flying(null) });
      await flush();
      expect(lastShadow.querySelector('.in-air')).toBeNull();
    });
  });

  describe('your trips', () => {
    const fakeTrips = (entries) => ({ entries: () => entries, clear: vi.fn() });

    it('lists recent trips, newest first, and can clear them', async () => {
      const trips = fakeTrips([
        { type: 'landed', at: Date.UTC(2026, 8, 23, 16, 55), countryId: 'swi', countryName: 'Switzerland', capacity: 28, items: [[272, 5273, 900], [273, 0, 400]] },
        { type: 'flight', at: Date.UTC(2026, 8, 23, 17, 28), from: 'Zurich', to: 'Torn', arrivalAt: Date.UTC(2026, 8, 23, 19, 28) },
      ]);
      mount(fakeStock(), { trips });
      await flush();
      openSettings();
      expect(text()).toContain('✈ Your trips (2)');
      const items = [...lastShadow.querySelectorAll('.trips li')].map((li) => li.textContent);
      expect(items[0]).toBe('17:28:00 TCT — Zurich → Torn, landing about 19:28 TCT');
      expect(items[1]).toBe('16:55:00 TCT — landed in  Switzerland · carry 28 · 1 of 2 items in stock');
      button('Clear history').click();
      expect(trips.clear).toHaveBeenCalled();
    });

    it('has a "Share trip reports" switch, on by default, that the player can turn off', async () => {
      mount(fakeStock(), { trips: fakeTrips([]) });
      await flush();
      openSettings();
      const box = lastShadow.querySelector('input[aria-label="Share trip reports"]');
      expect(box.checked).toBe(true);
      box.checked = false;
      box.dispatchEvent(new Event('change'));
      expect(prefs.load().shareTrips).toBe(false);
    });

    it('switches to the country the player landed in when told prefs changed', async () => {
      const stock = fakeStock();
      const handle = mount(stock, { trips: fakeTrips([]) });
      await flush();
      prefs.update({ destinationId: 'swi', capacity: 28 });
      handle.reloadPrefs();
      await flush();
      expect(lastShadow.querySelector('[aria-label="Destination"]').value).toBe('swi');
      expect(stock.country).toHaveBeenLastCalledWith('swi');
    });
  });

  it('⚙ swaps to a settings view with trips, account and admin; Back returns to the list', async () => {
    prefs.setToken('tok');
    prefs.setUser({ tornUserId: 3954550, isAdmin: true });
    const api = { validateKey: vi.fn(), me: vi.fn(() => new Promise(() => {})), adminSummary: vi.fn() };
    mount(fakeStock(), { api, trips: { entries: () => [], clear: vi.fn() } });
    await flush();
    // Main view: the list, no account/admin/trips.
    expect(lastShadow.querySelector('.list')).not.toBeNull();
    expect(text()).not.toContain('Signed in as');
    expect(text()).not.toContain('📊 Admin');
    expect(text()).not.toContain('Your trips');
    openSettings();
    expect(lastShadow.querySelector('[aria-label="Settings"]').getAttribute('aria-pressed')).toBe('true');
    expect(lastShadow.querySelector('.list')).toBeNull();
    expect(text()).toContain('✈ Your trips');
    expect(text()).toContain('Signed in as 3954550');
    expect(text()).toContain('📊 Admin');
    backToMain();
    expect(lastShadow.querySelector('.list')).not.toBeNull();
    // The cog also works as a toggle.
    openSettings();
    openSettings();
    expect(lastShadow.querySelector('.list')).not.toBeNull();
  });

  it('restores a height the player chose, and drops it while minimised', async () => {
    const panelEl = () => lastShadow.querySelector('.panel');
    mount(fakeStock());
    await flush();
    expect(panelEl().style.height).toBe(''); // never resized: fit the content
    document.body.innerHTML = '';
    prefs.update({ panel: { height: 500 } });
    mount(fakeStock());
    await flush();
    expect(panelEl().style.height).toBe('500px');
    lastShadow.querySelector('[aria-label="Minimise"]').click();
    expect(panelEl().style.height).toBe('');
    expect(panelEl().classList.contains('min')).toBe(true);
    lastShadow.querySelector('[aria-label="Expand"]').click();
    expect(panelEl().style.height).toBe('500px');
  });

  it('restores the item list height the player chose, on every redraw', async () => {
    mount(fakeStock());
    await flush();
    expect(lastShadow.querySelector('.list').style.height).toBe(''); // untouched: CSS default
    document.body.innerHTML = '';
    prefs.update({ panel: { listHeight: 400 } });
    mount(fakeStock());
    await flush();
    expect(lastShadow.querySelector('.list').style.height).toBe('400px');
    lastShadow.querySelector('.chip').click(); // any redraw rebuilds the list
    expect(lastShadow.querySelector('.list').style.height).toBe('400px');
  });

  describe('✈ Best trips', () => {
    // Mexico: 26 min each way (standard). Plushie +$500 each, Flower sold out.
    const MEXICO = {
      id: 'mex', updatedAt: NOW - MIN, stale: false,
      items: [
        { id: 1, name: 'Plushie', qty: 300, price: 100, marketPrice: 600 },
        { id: 2, name: 'Flower', qty: 0, price: 100, marketPrice: 900 },
      ],
    };
    const withAll = (extra = {}) => ({ ...fakeStock(), all: vi.fn(async () => [MEXICO]), predictions: vi.fn(async () => ({ shelves: [] })), ...extra });

    it('ranks in-stock trips and opens the picked item', async () => {
      prefs.update({ capacity: 10 });
      const stock = withAll();
      mount(stock);
      await flush();
      button('✈ Best trips right now').click();
      await flush();
      expect(text()).toContain('Mexico — Plushie');
      expect(text()).toContain('+$4,700 per trip (10)'); // after the default 5% fee: ($600 x 0.95 - $100) x 10
      expect(text()).toContain('selling with 5% fee');
      expect(text()).not.toContain('Premium');
      expect(text()).not.toContain('Flower'); // sold out, and no restock predicted for it
      lastShadow.querySelector('.best-row').click();
      await flush();
      expect(prefs.load()).toMatchObject({ destinationId: 'mex', itemId: 1 });
      expect(lastShadow.querySelector('.best-row')).toBeNull(); // back on the main view
    });

    it('free players: hides items that will sell out before you land, shows the chance for the rest', async () => {
      const MEX2 = { ...MEXICO, items: [...MEXICO.items, { id: 3, name: 'Xanax', qty: 40, price: 100, marketPrice: 9000 }] };
      const stock = withAll({
        all: vi.fn(async () => [MEX2]),
        shelfLives: vi.fn(async () => ({ shelves: [
          { country: 'mex', itemId: 1, lives: [90, 120, 100, 110, 95, 130], lastRestockAt: NOW - 5 * MIN },
          { country: 'mex', itemId: 3, lives: [2, 1.5, 3, 2, 1.6, 2.2], lastRestockAt: NOW - MIN },
        ] })),
      });
      mount(stock);
      await flush();
      button('✈ Best trips right now').click();
      await flush();
      expect(stock.shelfLives).toHaveBeenCalled();
      expect(text()).toContain('Mexico — Plushie');
      expect(text()).toMatch(/✅ \d+% chance of stock when you land/);
      expect(text()).not.toContain('Xanax'); // sells out in ~2 min: gone before a 26-min flight lands
    });

    it('says so when sell-out speed could not be checked', async () => {
      const stock = withAll({ shelfLives: vi.fn(async () => { throw new Error('offline'); }) });
      mount(stock);
      await flush();
      button('✈ Best trips right now').click();
      await flush();
      expect(text()).toContain("Couldn't check sell-out speed: offline");
      expect(text()).toContain('? Not enough sell-out history yet');
    });

    it('adds a sold-out item predicted to restock just before you land, even when not signed in', async () => {
      const land = NOW + 24 * MIN; // Mexico, Standard
      const stock = withAll({
        predictions: vi.fn(async () => ({ shelves: [{ country: 'mex', itemId: 2, confidence: 'HIGH', prediction: { earliest: land - 10 * MIN, optimal: land - 2 * MIN, latest: land + 5 * MIN } }] })),
      });
      mount(stock);
      await flush();
      button('✈ Best trips right now').click();
      await flush();
      expect(stock.predictions).toHaveBeenCalled();
      expect(text()).toContain('Mexico — Flower');
      expect(text()).toContain('🔮 Sold out now — restock ≈');
    });

    it("says so when restock predictions couldn't be loaded", async () => {
      const stock = withAll({ predictions: vi.fn(async () => { throw new Error('offline'); }) });
      mount(stock);
      await flush();
      button('✈ Best trips right now').click();
      await flush();
      expect(text()).toContain("Couldn't load restock predictions: offline");
      expect(text()).toContain('Mexico — Plushie'); // in-stock trips still shown
    });
  });

  describe('💰 most profitable in stock', () => {
    const it_ = (id, name, qty, price, marketPrice) => ({ id, name, qty, price, marketPrice });

    it('picks the highest profit that is in stock; sold-out and losing items never win', () => {
      const items = [it_(1, 'Gone', 0, 100, 9000), it_(2, 'Loss', 50, 700, 600), it_(3, 'Good', 50, 100, 600), it_(4, 'Better', 50, 100, 900)];
      expect(bestInStockId(items)).toBe(4);
      expect(bestInStockId([it_(1, 'Gone', 0, 100, 9000), it_(2, 'Loss', 50, 700, 600), it_(5, 'NoValue', 50, 100, null)])).toBeNull();
    });

    it('with a carry limit, a nearly-empty shelf loses to a full one', () => {
      const items = [it_(1, 'Three left', 3, 100, 1100), it_(2, 'Plenty', 500, 100, 600)];
      expect(bestInStockId(items)).toBe(1); // per item: +1000 vs +500
      expect(bestInStockId(items, 10)).toBe(2); // per trip: 3 x 1000 vs 10 x 500
    });

    it('marks that row in the list with 💰 and keeps it while filtering', async () => {
      const country = { ...JAPAN, items: [it_(8, 'Axe', 5, 4200, 9000), it_(206, 'Xanax', 0, 830000, 900000), it_(9, 'Kama', 5, 100, 200)] };
      mount(fakeStock({ country }));
      await flush();
      const best = lastShadow.querySelector('.item-row.best-now');
      expect(best.textContent).toContain('💰 Axe');
      expect(lastShadow.querySelectorAll('.best-now')).toHaveLength(1);
      button('In stock').click();
      expect(lastShadow.querySelector('.item-row.best-now').textContent).toContain('Axe');
    });
  });

  it('offers a later restock when the predicted one is out of reach on a long flight', async () => {
    // Japan standard flight 3h45m, restock predicted at 04:00 (in 1h): out of reach. Restocks come every
    // ~2h10m, so the next reachable one is two gaps later (08:20), leaving at 04:52 to land 5 min after it (3h33m flight).
    const optimal = NOW + 60 * MIN;
    const detail = xanaxDetail({
      prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 10 * MIN, latest: optimal + 10 * MIN, sampleSize: 30 },
      stats: { restocksSeen: 30, lastRestockAt: NOW - 70 * MIN, medianEmptyMinutes: 120, cycle: { medianMinutes: 130, spreadMinutes: 5 } },
    });
    mount(fakeStock({ detail }));
    await flush();
    expect(text()).toContain('⏳ WAIT — for a later restock');
    expect(text()).toContain('Too late for that one. Next chance: restock ≈ 08:20 TCT');
    expect(text()).toContain('Leave at 04:52 TCT (in 1h 52m)');
    expect(text()).toContain('Less certain: 3 restocks ahead, using the usual 2h 10m gap between restocks here.');
    expect(text()).not.toContain('🔴 LATE');
  });

  it("says LEAVE NOW (green) inside the later restock's leave window, instead of moving on", async () => {
    // Bug 2026-09-25: this box only ever said "wait", then jumped to the restock after. Standard flight
    // 3h33m; the later restock is at NOW + 3h31m, so leaving now lands 2 min after it (inside +1..+4).
    const optimal = NOW + 81 * MIN; // out of reach; one 2h10m gap later = NOW + 211 min
    const detail = xanaxDetail({
      prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 10 * MIN, latest: optimal + 10 * MIN, sampleSize: 30 },
      stats: { restocksSeen: 30, lastRestockAt: NOW - 70 * MIN, medianEmptyMinutes: 120, cycle: { medianMinutes: 130, spreadMinutes: 5 } },
    });
    mount(fakeStock({ detail }));
    await flush();
    expect(lastShadow.querySelector('.status.go').textContent).toBe('🟢 LEAVE NOW — best time to fly');
    expect(lastShadow.querySelector('.later.open .fly-now').textContent).toContain("Fly now — you'd land 06:33 TCT");
    expect(text()).toContain('your best chance of getting stock when you land');
    expect(text()).not.toContain('WAIT');
    expect(text()).not.toContain('Leave at');
  });

  it("says LEAVE NOW (green) inside the predicted restock's leave window", async () => {
    const optimal = NOW + 211 * MIN; // leaving now (3h33m) lands 2 min after it
    const detail = xanaxDetail({
      prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 10 * MIN, latest: optimal + 10 * MIN, sampleSize: 30 },
      stats: { restocksSeen: 30, lastRestockAt: NOW - 70 * MIN, medianEmptyMinutes: 120, cycle: { medianMinutes: 130, spreadMinutes: 5 } },
    });
    mount(fakeStock({ detail }));
    await flush();
    expect(lastShadow.querySelector('.status.go').textContent).toBe('🟢 LEAVE NOW — best time to fly');
    expect(lastShadow.querySelector('.fly-now').textContent).toContain("Fly now — you'd land 06:33 TCT");
    expect(text()).not.toContain('Too late for that one');
  });

  it('shows the installed version next to the credits', async () => {
    mount(fakeStock(), { version: '0.11.1' });
    await flush();
    expect(lastShadow.querySelector('.credit').textContent).toContain('Predictions are estimates, never guarantees. · v0.11.1');
  });

  it('offers a later restock on a new shelf too (LOW CONFIDENCE, the case seen live)', async () => {
    // Only 4 past restocks: the rule of thumb says LOW confidence, so the state is LOW_CONFIDENCE, not LATE.
    const optimal = NOW + 60 * MIN;
    const detail = xanaxDetail({
      prediction: { model: 'empty-conditional', asOf: NOW, optimal, earliest: optimal - 10 * MIN, latest: optimal + 10 * MIN, sampleSize: 4 },
      stats: { restocksSeen: 5, lastRestockAt: NOW - 70 * MIN, medianEmptyMinutes: 120, cycle: { medianMinutes: 130, spreadMinutes: 5 } },
    });
    mount(fakeStock({ detail }));
    await flush();
    expect(text()).toContain('LOW CONFIDENCE'); // stays honest about the confidence
    expect(text()).toContain('Too late for that one. Next chance: restock ≈ 08:20 TCT');
    expect(text()).toContain('Leave at 04:52 TCT');
  });

  it('never renders null / undefined / NaN', async () => {
    mount(fakeStock({ detail: xanaxDetail({ price: null, prediction: null, current: null, stats: null }) }));
    await flush();
    expect(text()).not.toMatch(/\bnull\b|\bundefined\b|NaN/);
  });

  it('migrates an old slug item preference to the Xanax id', async () => {
    prefs.save({ ...prefs.load(), itemId: 'xanax' });
    mount(fakeStock());
    await flush();
    expect(prefs.load().itemId).toBe(206);
  });

  it('closes to a launcher and reopens, persisting state', async () => {
    mount(fakeStock());
    await flush();
    lastShadow.querySelector('[aria-label="Close"]').click();
    expect(prefs.load().panel.closed).toBe(true);
    expect(lastShadow.querySelector('.panel').classList.contains('hidden')).toBe(true);
    lastShadow.querySelector('.launcher').click();
    expect(prefs.load().panel.closed).toBe(false);
  });

  // Owner request 2026-12-09: the closed-panel 🌎 button can be moved (drag, or arrow keys for keyboard users).
  describe('movable 🌎 launcher', () => {
    const ptr = (el, type, x, y) => el.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, bubbles: true }));
    const closed = async () => {
      mount(fakeStock());
      await flush();
      lastShadow.querySelector('[aria-label="Close"]').click();
      return lastShadow.querySelector('.launcher');
    };
    const vw = () => window.innerWidth;
    const vh = () => window.innerHeight;

    it('starts in the bottom-right corner', async () => {
      const l = await closed();
      expect(l.style.left).toBe(`${vw() - 56}px`);
      expect(l.style.top).toBe(`${vh() - 56}px`);
    });

    it('drags to a new spot, remembers it, and the drag does not open the panel', async () => {
      const l = await closed();
      ptr(l, 'pointerdown', 900, 700);
      ptr(l, 'pointermove', 600, 400);
      ptr(l, 'pointerup', 600, 400);
      l.click(); // browsers fire a click after the drag ends
      expect(prefs.load().panel.closed).toBe(true);
      expect(prefs.load().panel.launcherX).toBe(vw() - 56 - 300);
      expect(prefs.load().panel.launcherY).toBe(vh() - 56 - 300);
      expect(l.style.left).toBe(`${vw() - 356}px`);
      // The next plain click still opens it.
      l.click();
      expect(prefs.load().panel.closed).toBe(false);
    });

    it('a tiny wobble while clicking still opens the panel', async () => {
      const l = await closed();
      ptr(l, 'pointerdown', 900, 700);
      ptr(l, 'pointermove', 902, 701);
      ptr(l, 'pointerup', 902, 701);
      l.click();
      expect(prefs.load().panel.closed).toBe(false);
      expect(prefs.load().panel.launcherX).toBeNull();
    });

    it('keeps it on screen', async () => {
      const l = await closed();
      ptr(l, 'pointerdown', 900, 700);
      ptr(l, 'pointermove', -5000, 9000);
      ptr(l, 'pointerup', -5000, 9000);
      expect(l.style.left).toBe('0px');
      expect(l.style.top).toBe(`${vh() - 40}px`);
    });

    it('arrow keys move it 10 px (keyboard alternative to dragging)', async () => {
      const l = await closed();
      l.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      l.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      expect(prefs.load().panel.launcherX).toBe(vw() - 66);
      expect(prefs.load().panel.launcherY).toBe(vh() - 66);
      expect(prefs.load().panel.closed).toBe(true);
    });

    it('restores a saved spot on a new page', async () => {
      prefs.update({ panel: { closed: true, launcherX: 100, launcherY: 200 } });
      mount(fakeStock());
      await flush();
      const l = lastShadow.querySelector('.launcher');
      expect(l.style.left).toBe('100px');
      expect(l.style.top).toBe('200px');
    });
  });

  it('minimise toggles the body and is remembered', async () => {
    mount(fakeStock());
    await flush();
    lastShadow.querySelector('[aria-label="Minimise"]').click();
    expect(prefs.load().panel.minimised).toBe(true);
    expect(lastShadow.querySelector('.body').classList.contains('hidden')).toBe(true);
  });

  it('rejects a malformed API key without calling the server', async () => {
    const api = { validateKey: vi.fn(), me: vi.fn() };
    mount(fakeStock(), { api });
    await flush();
    openSettings();
    lastShadow.querySelector('input[type=password]').value = 'short';
    button('Sign in').click();
    await flush();
    expect(api.validateKey).not.toHaveBeenCalled();
    expect(text()).toContain('16 letters/numbers');
  });

  it('signs in, stores only the session token, and shows the user', async () => {
    const api = {
      validateKey: vi.fn(async () => ({ token: 'sess', user: { tornUserId: 123 } })),
      me: vi.fn(),
    };
    mount(fakeStock(), { api });
    await flush();
    openSettings();
    lastShadow.querySelector('input[type=password]').value = 'ABCDEFGH12345678';
    button('Sign in').click();
    await flush();
    expect(api.validateKey).toHaveBeenCalledWith('ABCDEFGH12345678');
    expect(prefs.getToken()).toBe('sess');
    expect(text()).toContain('Signed in as 123');
  });
});

describe('in-air box with "Max wait abroad"', () => {
  it('a landing before the restock but inside the chosen wait reads as planned, not "after it"', () => {
    const el = inAirView({
      flight: { arrivalAt: NOW + 10 * MIN, countryId: 'jap', to: 'Tokyo' }, destination: { name: 'Japan' },
      check: { kind: 'onTime', restockAt: NOW + 15 * MIN, offsetMin: -5, restocksAhead: 0 }, itemName: 'Xanax', now: NOW,
    });
    expect(el.textContent).toContain('you land about 5 min before it');
    expect(el.textContent).toContain('within the wait you chose');
    expect(el.textContent).not.toContain('after it');
  });
});

describe('panel: "Max wait abroad" setting (owner 2026-11-15)', () => {
  let prefs;
  beforeEach(() => {
    document.body.innerHTML = '';
    prefs = createPrefsStore(memStorage());
  });
  const mount = (stock, extra = {}) => mountPanel({ prefs, stock, api: null, now: () => NOW, autoRefresh: false, ...extra });

  it('is in Settings, saves the choice and reloads the item with it', async () => {
    const stock = fakeStock();
    mount(stock);
    await flush();
    openSettings();
    const sel = lastShadow.querySelector('[aria-label="Max wait abroad"]');
    expect(sel).not.toBeNull();
    expect([...sel.options].map((o) => o.value)).toEqual(['0', '5', '10', '15', '20']);
    expect(sel.value).toBe('0');
    expect(text()).toContain('mugging');
    const before = stock.item.mock.calls.length;
    sel.value = '15';
    sel.dispatchEvent(new Event('change'));
    await flush();
    expect(prefs.load().maxWaitMin).toBe(15);
    expect(stock.item.mock.calls.length).toBeGreaterThan(before);
  });

  it('item card explains a landing before the restock, the chosen wait and the typical wait', async () => {
    const d = xanaxDetail();
    d.prediction = { ...d.prediction, aim: { minutes: -7, chance: 0.5, cases: 200, maxWaitMin: 15, typicalWaitMin: 8 } };
    mount(fakeStock({ detail: d }));
    await flush();
    expect(text()).toContain('Aiming to land 7 min before the predicted restock');
    expect(text()).toContain('waiting up to 15 min (typically 8)');
    expect(text()).toContain('found stock 50%');
    expect(text()).not.toContain('Chance of stock if you land -7');
    expect(text()).toContain('to land between 7 min before and 4 min after the restock');
    expect(text()).not.toContain('-7');
  });
});

describe('item card: overdue / missed restock (2026-11-16)', () => {
  let prefs;
  beforeEach(() => {
    document.body.innerHTML = '';
    prefs = createPrefsStore(memStorage());
  });
  const mount = (stock) => mountPanel({ prefs, stock, api: null, now: () => NOW, autoRefresh: false });

  it('a guess counted on from a missed restock says so, and still says when to leave', async () => {
    const d = xanaxDetail();
    d.prediction = { ...d.prediction, missedRestocks: 1 };
    mount(fakeStock({ detail: d }));
    await flush();
    expect(text()).toContain('A restock was probably missed');
    expect(text()).toContain('sold out between our checks');
    expect(text()).toContain('Leave at');
  });

  it('an overdue restock says it could come any minute', async () => {
    const d = xanaxDetail();
    d.prediction = { ...d.prediction, overdue: true };
    mount(fakeStock({ detail: d }));
    await flush();
    expect(text()).toContain('Restock overdue');
    expect(text()).toContain('could come any minute');
  });

  it('a normal guess shows neither', async () => {
    mount(fakeStock({ detail: xanaxDetail() }));
    await flush();
    expect(text()).not.toContain('probably missed');
    expect(text()).not.toContain('overdue');
  });
});
