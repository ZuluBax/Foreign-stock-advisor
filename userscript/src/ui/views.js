// Pure view builders: data in, DOM out. No fetching, no state — easy to test.

import { h, fmtMoney, fmtQty } from './dom.js';
import { formatTct, formatAge, formatDuration, tctWithLocal, tctRangeWithLocal } from '../util/time.js';
import { planFlight, nextReachableRestock, landingWindow } from '../../../prediction-engine/src/flight.ts';
import { chanceStillStocked } from '../../../prediction-engine/src/depletion.ts';
import { flagEl } from './flags.js';
import { recorderLateMinutes } from '../services/recorderWatch.js';
import { getDestination } from '../config/destinations.js';

const PROMETHEUS_EVERY_MS = 15 * 60_000; // worker LEAN_SECONDARY_EVERY_MIN

// The landing window depends on the shelf (its measured aim, owner 2026-09-29): +1–4, or up to the aim (max +5; +10 on slow-selling shelves since 2026-11-15).
const landingText = (p) => {
  const w = landingWindow(p);
  return w.afterMin < 0 ? `between ${-w.afterMin} min before and ${w.byMin} min after the restock` : `${w.afterMin}–${w.byMin} min after the restock`;
};
/** The 🎯 line: where we aim to land, and with "Max wait abroad" how long you may wait (2026-11-15). */
function aimText(aim) {
  const odds = `found stock ${pct(aim.chance)} of the time in ${aim.cases} past guesses here`;
  if (!aim.maxWaitMin) return `🎯 Aiming to land ${aim.minutes} min after the restock: that ${odds}.`;
  const where = aim.minutes < 0 ? `${-aim.minutes} min before the predicted restock` : aim.minutes === 0 ? 'right at the predicted restock' : `${aim.minutes} min after the predicted restock`;
  return `🎯 Aiming to land ${where}, waiting up to ${aim.maxWaitMin} min (typically ${aim.typicalWaitMin ?? 0}) if it's late: that ${odds}.`;
}
import { profitEach, profitPerTrip, parseCapacity, profitAfterFee, FEE_OPTIONS, feeFor, tripAfterFee, cashToTake } from '../util/profit.js';

const perHourText = (r) => `${signedMoney(r.perHour)}/hour${r.perHourIsPerItem ? ' per item' : ''}`;

const signedMoney = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + fmtMoney(Math.abs(n));

// Measured accuracy is shown only once enough predictions have been scored to mean something.
const MIN_SCORED_TO_SHOW = 10;
// Below this share of the time in stock, the item detail shows it in red (idea: Torn Travel Companion).
const RARE_SHARE = 0.25;
const pct = (x) => `${Math.round(x * 100)}%`;

// How long stock lasted after recent restocks, newest first: "1.5, 6.3, 4.8 min".
const livesText = (lives) => lives.slice(-5).reverse().map((m) => (m < 1 ? '<1' : m < 10 ? String(Math.round(m * 10) / 10) : String(Math.round(m)))).join(', ');

/** "Chance of stock when you land" line, or null when there isn't enough history (see chanceStillStocked). */
function landingChance(lives, afterMin, alreadyMin, when) {
  const c = lives?.length ? chanceStillStocked(lives, afterMin, alreadyMin) : null;
  if (!c) return null;
  const cls = c.chance >= 0.7 ? 'chance-ok' : c.chance >= 0.4 ? 'chance-mid' : 'chance-bad';
  return h('div', { class: `chance ${cls}` }, 'Chance of stock ', when, ': ', h('strong', {}, pct(c.chance)),
    h('span', { class: 'small' }, ` (stock lasted ${livesText(lives)} min after the last restocks, newest first)`));
}

/**
 * ✈ In the air (flight tracker, 2026-09-25): where the current flight lands and when, and — for the
 * item shown in the panel — how that landing lines up with its restock (check from flightCheck).
 */
export function inAirView({ flight, destination, check = null, itemName = null, now }) {
  const landed = now >= flight.arrivalAt;
  const home = flight.countryId === 'torn';
  const where = home ? 'Torn' : destination?.name ?? flight.to;
  const head = landed
    ? h('div', {}, `✈ Landed in ${where} at `, h('strong', {}, tctWithLocal(flight.arrivalAt)))
    : h('div', {}, `✈ Flying ${home ? 'home ' : ''}to ${where} — landing `, h('strong', {}, tctWithLocal(flight.arrivalAt)), ` (in ${formatDuration((flight.arrivalAt - now) / 60_000)})`);
  const lines = [head];
  if (!flight.countryId) {
    lines.push(h('div', { class: 'small' }, `Open Torn's Travel Agency once so the app learns which country ${flight.to} is in.`));
  } else if (!home && check && itemName) {
    lines.push(checkLine(check, itemName));
  }
  const tone = check?.kind === 'onTime' || check?.kind === 'inStock' ? ' ok' : check?.kind === 'early' ? ' early' : check?.kind === 'late' ? ' late' : '';
  return h('div', { class: `in-air${tone}`, role: 'status' }, ...lines);
}

function checkLine(check, itemName) {
  const ahead = check.restocksAhead > 0 ? h('div', { class: 'small' }, `Less certain: ${check.restocksAhead + 1} restocks ahead.`) : null;
  const due = (at) => [`${itemName} restock ≈ `, h('strong', {}, tctWithLocal(at))];
  const mins = (m) => `${Math.max(1, Math.round(Math.abs(m)))} min`; // never "0 min"
  switch (check.kind) {
    case 'inStock':
      return h('div', {}, `🟢 ${itemName} in stock now (${fmtQty(check.qty)}) — it may sell out before you land.`);
    case 'onTime':
      // Before the restock but inside the player's "Max wait abroad" (2026-11-15).
      if (check.offsetMin < 0) return h('div', {}, h('div', {}, '🟢 ', ...due(check.restockAt), ` — you land about ${mins(check.offsetMin)} before it, within the wait you chose.`), ahead);
      return h('div', {}, h('div', {}, '🟢 ', ...due(check.restockAt), ` — you land ${mins(check.offsetMin)} after it. Right on time.`), ahead);
    case 'early':
      return h('div', {}, h('div', {}, '🟠 ', ...due(check.restockAt),
        check.offsetMin < 0 ? ` — you land about ${mins(check.offsetMin)} before it: expect to wait.` : ' — you land right as it restocks: it may not be on the shelf yet.'), ahead);
    case 'late':
      return h('div', {}, h('div', {}, '🔴 ', ...due(check.restockAt), ` — you land about ${mins(check.offsetMin)} after it: it may be sold out.`), ahead);
    default:
      return h('div', { class: 'small' }, `No restock guess for ${itemName} yet.`);
  }
}

// Item categories (owner, 2026-09-28); ids match the Worker's itemCategory().
export const CATEGORIES = [
  ['plushie', 'Plushies'],
  ['flower', 'Flowers'],
  ['drug', 'Drugs'],
  ['weapon', 'Weapons'],
  ['temporary', 'Temporary'],
  ['defensive', 'Defensive'],
  ['other', 'Other'],
];

export const FILTERS = [
  ['all', 'All'],
  ['in', 'In stock'],
  ['out', 'Sold out'],
];

/**
 * The most profitable item you can buy here right now: in stock, with a positive profit. Uses profit
 * per trip when the carry limit is known (so a shelf with 3 left can't beat a full one), else per item.
 * Returns its id, or null when nothing in stock makes a profit.
 */
export function bestInStockId(items, capacity = null, fee = 0) {
  let best = null;
  for (const i of items ?? []) {
    if (!(i.qty > 0)) continue;
    const each = profitAfterFee(i.marketPrice, i.price, fee);
    if (each === null || each <= 0) continue;
    const trip = profitPerTrip({ each, capacity, qty: i.qty });
    const score = trip ? trip.total : each;
    if (!best || score > best.score) best = { id: i.id, score };
  }
  return best?.id ?? null;
}

/** Item list for one country. */
export function itemList({ country, loading = false, filter, category = 'all', onCategory = null, selectedId, onSelect, onFilter, now, watched = new Set(), sort = 'name', onSort = null, capacity = null, fee = 0 }) {
  if (!country) return h('div', { class: 'status unknown' }, loading ? 'Loading…' : 'No data for this country yet.');
  // Only the categories this country sells get a chip. A saved pick the country doesn't sell counts as All.
  const present = CATEGORIES.filter(([id]) => country.items.some((i) => i.category === id));
  const cat = present.some(([id]) => id === category) ? category : 'all';
  const items = country.items
    .filter((i) => filter === 'in' ? i.qty > 0 : filter === 'out' ? i.qty === 0 : true)
    .filter((i) => cat === 'all' || i.category === cat);
  const byProfit = sort === 'profit';
  // Worked out from every item, not just the filtered ones, so the 💰 never moves when filtering.
  const bestId = bestInStockId(country.items, capacity, fee);
  if (byProfit) {
    // Best earners first; items without a market value go last.
    const p = (i) => profitEach(i.marketPrice, i.price) ?? -Infinity;
    items.sort((a, b) => p(b) - p(a));
  }
  const meta = h('div', { class: 'meta' },
    country.fromPage ? `From the shop you're in · ${formatTct(country.updatedAt)} TCT`
      : country.updatedAt ? `Updated ${formatAge(country.updatedAt, now)} · ${formatTct(country.updatedAt)} TCT` : 'No update time',
    country.stale ? h('span', { class: 'warn' }, ' · may be out of date') : null);
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': 'Filter items' },
    FILTERS.map(([id, label]) => h('button', { class: `chip${filter === id ? ' on' : ''}`, 'aria-pressed': String(filter === id), onclick: () => onFilter(id) }, label)),
    onSort
      ? h('button', { class: `chip sort${byProfit ? ' on' : ''}`, 'aria-pressed': String(byProfit), title: 'Sort by profit per item (Torn market value − price abroad)', onclick: () => onSort(byProfit ? 'name' : 'profit') }, byProfit ? 'Sort: Profit' : 'Sort: Name')
      : null);
  // No chips before the server knows categories (older server, or its first hourly Torn read pending).
  const catChips = onCategory && present.length
    ? h('div', { class: 'chips cats', role: 'group', 'aria-label': 'Item category' },
        [['all', 'All'], ...present].map(([id, label]) => h('button', { class: `chip${cat === id ? ' on' : ''}`, 'aria-pressed': String(cat === id), onclick: () => onCategory(id) }, label)))
    : null;
  const list = h('div', { class: 'list', role: 'list' },
    items.length === 0
      ? h('div', { class: 'small pad' }, 'Nothing matches this filter.')
      : items.map((i) => h('button', {
          class: `item-row${i.id === selectedId ? ' selected' : ''}${i.qty === 0 ? ' empty' : ''}${i.id === bestId ? ' best-now' : ''}`,
          title: i.id === bestId ? 'Most profitable item you can buy here right now' : null,
          role: 'listitem',
          'aria-current': i.id === selectedId ? 'true' : null,
          onclick: () => onSelect(i.id),
        },
        h('span', { class: 'name' },
          i.id === bestId ? h('span', { class: 'best-mark', 'aria-label': 'Most profitable right now' }, '💰 ') : null,
          watched.has(i.id) ? h('span', { class: 'star', 'aria-label': 'Watched' }, '★ ') : null, i.name),
        h('span', { class: 'qty' }, i.qty === 0 ? 'SOLD OUT' : fmtQty(i.qty)),
        byProfit
          ? h('span', { class: `price ${(profitEach(i.marketPrice, i.price) ?? 0) >= 0 ? 'gain' : 'loss'}` }, profitEach(i.marketPrice, i.price) === null ? '–' : signedMoney(profitEach(i.marketPrice, i.price)))
          : h('span', { class: 'price' }, fmtMoney(i.price)))));
  return h('div', {}, meta, chips, catChips, list);
}

/** Best trips: will it still be there when you land (see stockCheck in util/bestTrips.js)? */
function landingStockLine(r) {
  if (r.stockCheck === 'likely') {
    return h('div', { class: 'small chance chance-ok' }, '✅ ', h('strong', {}, pct(r.landingChance)), ` chance of stock when you land ${tctWithLocal(r.arriveAt)}`);
  }
  if (r.stockCheck === 'steady') return h('div', { class: 'small chance chance-ok' }, '✅ Has not sold out since our records began');
  return h('div', { class: 'small warn' }, '? Not enough sell-out history yet to check it lasts until you land');
}

/**
 * "Best trips right now" list. rows come from util/bestTrips.js; picking one opens that item.
 */
export function bestTripsView({ rows, predictionsError = null, livesError = null, hasCapacity, methodLabel, feeLabel = null, getDestination, onPick }) {
  const list = rows.length === 0
    ? h('div', { class: 'small pad' }, 'Nothing profitable should still be in stock when you land. Check again in a few minutes.')
    : h('div', { class: 'best', role: 'list' }, rows.map((r, i) => h('button', { class: 'best-row', role: 'listitem', onclick: () => onPick(r) },
        h('div', { class: 'best-top' },
          h('span', { class: 'rank' }, `${i + 1}.`),
          flagEl(r.country, 16),
          h('span', { class: 'best-name' }, `${getDestination(r.country)?.name ?? r.country} — ${r.name}`)),
        h('div', { class: 'best-money' },
          h('strong', { class: 'gain' }, r.trip !== null ? `${signedMoney(r.trip)} per trip (${r.units})` : `${signedMoney(r.each)} each`),
          h('span', { class: 'small' }, ` · ${perHourText(r)} · fly ${formatDuration(r.flightMinutes)}`)),
        r.kind === 'restock'
          ? h('div', { class: 'small warn' }, `🔮 Sold out now — restock ≈${tctWithLocal(r.restockAt)} · ${r.confidence.toLowerCase()} confidence`)
          : h('div', { class: `small${r.lowStock ? ' warn' : ''}` }, r.lowStock ? `Only ${fmtQty(r.qty)} left — may sell out before you land` : `${fmtQty(r.qty)} in stock now`),
        landingStockLine(r))));
  return h('div', { class: 'detail' },
    h('div', { class: 'small' }, `Leave now, flying ${methodLabel}${feeLabel ? `, selling with ${feeLabel}` : ''}: the 10 best items likely still in stock when you land, ranked by profit per hour there and back.`),
    list,
    livesError ? h('div', { class: 'small error' }, `Couldn't check sell-out speed: ${livesError}`) : null,
    hasCapacity ? null : h('div', { class: 'small' }, 'Tip: open a foreign shop once (or enter how many you carry on any item) to see profit per trip.'),
    predictionsError ? h('div', { class: 'small error' }, `Couldn't load restock predictions: ${predictionsError}`) : null,
    h('div', { class: 'small' }, 'Stock can sell out while you fly, and restock times are estimates.'));
}

const STATE_TEXT = {
  WAIT: ['⏳ WAIT', 'wait'],
  FLIGHT_WINDOW_OPEN: ['🟢 LEAVE NOW — best time to fly', 'go'],
  LATE: ['🔴 LATE', 'late'],
  LOW_CONFIDENCE: ['⚠️ LOW CONFIDENCE', 'low'],
  IN_STOCK: ['🟢 IN STOCK NOW', 'in'],
};

/** The "go" line: shown only while leaving now lands inside the shelf's landing window. */
function flyNow(arrival) {
  return h('div', { class: 'fly-now' }, h('strong', {}, 'Fly now'),
    ` — you'd land ${tctWithLocal(arrival)}, just after the restock: your best chance of getting stock when you land.`);
}

/** Detail card for one item: stock, price, restock prediction, and when to leave. */
export function itemDetail({ detail: full, row = null, countryUpdatedAt = null, countryId = null, destination, flightMinutes, now, watched = false, onToggleWatch = null, capacity = null, onCapacity = null, tripFee = 'sale', onTripFee = null }) {
  // Until the server's full answer arrives, show what the list already knows (stock + price).
  const detail = full ?? (row && {
    country: countryId,
    item: { id: row.id, name: row.name },
    current: { qty: row.qty, price: row.price, seenAt: countryUpdatedAt ?? now, stale: false },
    price: { current: row.price },
    prediction: null,
    stats: null,
    loadingMore: true,
  });
  if (!detail) return h('div', { class: 'status unknown' }, 'Pick an item above.');
  const { current, price, prediction, stats } = detail;
  const inStock = (current?.qty ?? 0) > 0;
  const partial = Boolean(detail.loadingMore);
  // Server-measured confidence (from this shelf's real track record) when available.
  const serverConfidence = detail.confidence ? { confidence: detail.confidence.label, reasons: detail.confidence.reasons } : null;
  const plan = planFlight({ prediction, flightMinutes, now, inStock, confidence: serverConfidence });
  // Too late for the predicted restock on a long flight? Offer the first later restock still reachable.
  // LOW_CONFIDENCE too: a new shelf (fewer than 5 checked predictions) is LOW, never LATE, and that is
  // exactly when this was missed live (Japan Xanax, 2026-09-23). Its label stays LOW CONFIDENCE.
  const later = !inStock && (plan.state === 'LATE' || plan.state === 'LOW_CONFIDENCE')
    ? nextReachableRestock({ prediction, cycle: stats?.cycle ?? null, flightMinutes, now })
    : null;
  // Inside the later restock's leave window: say GO. Before 2026-09-25 this box only ever said "wait"
  // and then silently moved on to the restock after, so players were never told to leave.
  const laterOpen = Boolean(later) && now >= later.departEarliest && now <= later.departLatest;
  const [stateLabel, stateClass] = later && plan.state === 'LATE'
    ? (laterOpen ? STATE_TEXT.FLIGHT_WINDOW_OPEN : ['⏳ WAIT — for a later restock', 'wait'])
    : STATE_TEXT[plan.state];

  const rows = [
    ['Stock now', current ? (inStock ? fmtQty(current.qty) : 'Sold out') : '–'],
    ['Last seen', current ? `${formatTct(current.seenAt)} TCT (${formatAge(current.seenAt, now)})` : '–'],
    // Rarely stocked = a big profit you'll hardly ever get to buy; red under RARE_SHARE.
    ...(stats?.inStock ? [['In stock', h('span', { class: stats.inStock.share < RARE_SHARE ? 'rare' : null },
      `${pct(stats.inStock.share)} of the time (last ${stats.inStock.cycles} restocks)`)]] : []),
    ['Price now', fmtMoney(price?.current)],
    ['Est. price on arrival', price?.estimate != null ? fmtMoney(price.estimate) : partial ? '…' : '–'],
    ['Likely price range', price?.low != null ? `${fmtMoney(price.low)} – ${fmtMoney(price.high)}` : partial ? '…' : '–'],
    ['Your flight', formatDuration(flightMinutes)],
  ];

  // Profit (free): Torn market value vs the price you'd pay abroad (estimate on arrival if we have one).
  const marketPrice = detail.market?.price ?? row?.marketPrice ?? null;
  const buyAt = price?.estimate ?? current?.price ?? null;
  const each = profitEach(marketPrice, buyAt);
  const trip = profitPerTrip({ each, capacity, qty: current?.qty ?? 0 });
  const feePick = onTripFee
    ? h('select', { class: 'fee-pick', 'aria-label': 'Selling fee for trip profit', onchange: (e) => onTripFee(e.target.value) },
        FEE_OPTIONS.map((o) => h('option', { value: o.id, selected: o.id === tripFee }, o.label)))
    : null;
  if (feePick) feePick.value = FEE_OPTIONS.some((o) => o.id === tripFee) ? tripFee : FEE_OPTIONS[0].id;
  // Trip total with the chosen fee taken off, and how much that fee is.
  const tripText = (t) => (t ? `${signedMoney(t.total)} (${trip.units} items${t.fees ? `, fees −⁠${fmtMoney(t.fees)}` : ''})` : 'Enter how many you carry');
  const profitRows = marketPrice === null ? [] : [
    [detail.market?.source === 'itemmarket' ? 'Item Market average' : 'Torn market value', fmtMoney(marketPrice)],
    ['Profit per item', each === null ? '–' : signedMoney(each)],
    [
      'Profit per trip',
      tripText(tripAfterFee({ marketPrice, buyPrice: buyAt, units: trip?.units, fee: feeFor(tripFee) })),
    ],
  ];

  // Cash to take (free): priced at the top of the likely range on arrival, so you don't land short.
  const cashPrice = price?.high ?? price?.estimate ?? current?.price ?? null;
  const cash = cashToTake({ capacity, qty: current?.qty ?? 0, price: cashPrice });
  const cashRows = cashPrice === null ? [] : [[
    'Cash to take',
    cash ? `${fmtMoney(cash.total)} (${cash.units} × ${price?.high != null ? 'up to ' : ''}${fmtMoney(cash.price)})` : 'Enter how many you carry',
  ]];

  const restock = [];
  if (partial) {
    restock.push(h('div', { class: 'small' }, 'Loading price estimate and restock details…'));
  } else if (inStock) {
    restock.push(h('div', { class: 'small' }, `In stock now. If you leave now you land at ${tctWithLocal(plan.arriveIfLeaveNow)} — it may sell out before then.`));
    // How far into this restock's life we are now, and at landing.
    if (stats?.lastRestockAt) {
      const already = Math.max(0, (now - stats.lastRestockAt) / 60_000);
      const line = landingChance(stats.shelfLives, already + flightMinutes, already, 'if you leave now');
      if (line) restock.push(line);
    }
  } else if (prediction) {
    // Product rule: never "WILL restock at" — always approximate, always with a window.
    restock.push(
      h('div', {}, 'Predicted restock: approximately ', h('strong', {}, tctWithLocal(prediction.optimal))),
      // "Restock", not just "window": players read a bare window as a time to leave (2026-09-24).
      h('div', {}, `Restock likely between: ${tctRangeWithLocal(prediction.earliest, prediction.latest)}`),
      // Off the usual pattern (MISSED_RESTOCK in prediction-engine/src/models.ts, 2026-11-16): say so, never hide it.
      prediction.overdue && !prediction.missedRestocks
        ? h('div', { class: 'small warn' }, '⏰ Restock overdue: empty longer than any usual wait here, so it could come any minute.')
        : null,
      prediction.missedRestocks
        ? h('div', { class: 'small warn' }, `A restock was probably missed: stock came and sold out between our checks${prediction.missedRestocks > 1 ? ` (${prediction.missedRestocks} times)` : ''}, so this guess counts on from it and is less certain.${prediction.overdue ? ' The next one is now overdue too: it could come any minute.' : ''}`)
        : null,
      // Server moved this guess by the shelf's usual miss (Xanax, 2026-09-24): say so, never hide it.
      Math.abs(prediction.biasShiftMs ?? 0) >= 60_000
        ? h('div', { class: 'small' }, `Moved ${Math.round(Math.abs(prediction.biasShiftMs) / 60_000)} min ${prediction.biasShiftMs < 0 ? 'earlier: restocks here have been coming early' : 'later: restocks here have been coming late'}.`)
        : null,
      // Measured on this shelf: which landing time found stock most often (owner 2026-09-29). Shown so a
      // "Leave at" later than +1 is never a surprise.
      prediction.aim ? h('div', { class: 'small' }, aimText(prediction.aim)) : null,
      // Landing before the restock (a chosen wait): the 🎯 line already gives the measured odds.
      landingWindow(prediction).aimMin >= 1
        ? landingChance(stats?.shelfLives, landingWindow(prediction).aimMin, 0, `if you land ${landingWindow(prediction).aimMin} min after the restock`)
        : null,
    );
  } else if (stats?.sellOutSeen === false) {
    // We started watching after it sold out, so we don't know how long it has been empty.
    restock.push(h('div', { class: 'small' }, 'This shelf was already empty when we started watching it. Predictions start from its next sell-out.'));
  } else {
    restock.push(h('div', { class: 'small' }, `Not enough history yet to predict (${stats?.restocksSeen ?? 0} restocks seen here so far).`));
  }
  const acc = detail.accuracy;
  if (!inStock && acc?.scored >= MIN_SCORED_TO_SHOW) {
    restock.push(h('div', { class: 'small' }, `Historical accuracy here: ${pct(acc.within5m)} within ±5 min (${acc.scored} predictions checked, typical miss ${acc.medianErrorMinutes} min${acc.windowHitRate != null ? `, window right ${pct(acc.windowHitRate)}` : ''}).`));
  }

  const leave = [];
  if (plan.departOptimal !== null && !inStock) {
    if (plan.state === 'WAIT') leave.push(h('div', {}, 'Leave at ', h('strong', {}, tctWithLocal(plan.departOptimal)), ` (in ${formatDuration(plan.minutesUntilDeparture)})`));
    if (plan.state === 'FLIGHT_WINDOW_OPEN') leave.push(flyNow(plan.arriveIfLeaveNow));
    // With a later restock on offer its box already says "Too late for that one"; this line next to
    // LEAVE NOW read as a contradiction (seen 2026-09-25).
    if (plan.state === 'LATE' && !later) leave.push(h('div', { class: 'small' }, 'You would probably land too long after the restock.'));
    // Once LATE the leave window is in the past: showing it only confuses (seen 2026-09-24).
    if (plan.state !== 'LATE') leave.push(h('div', { class: 'small' }, `Leave between ${tctRangeWithLocal(plan.departEarliest, plan.departLatest)} to land ${landingText(prediction)}.`));
  }
  if (later) {
    const ahead = later.restocksAhead + 1;
    leave.push(h('div', { class: `later${laterOpen ? ' open' : ''}` },
      h('div', {}, 'Too late for that one. Next chance: restock ≈ ', h('strong', {}, tctWithLocal(later.optimal))),
      laterOpen
        ? flyNow(plan.arriveIfLeaveNow)
        : h('div', {}, 'Leave at ', h('strong', {}, tctWithLocal(later.departOptimal)), ` (in ${formatDuration((later.departOptimal - now) / 60_000)})`),
      h('div', { class: 'small' }, `Leave between ${tctRangeWithLocal(later.departEarliest, later.departLatest)} to land ${landingText(prediction)}.`),
      h('div', { class: 'small warn' }, `Less certain: ${ahead} restocks ahead, using the usual ${formatDuration(stats.cycle.medianMinutes)} gap between restocks here.`)));
  }

  return h('div', { class: 'detail' },
    h('div', { class: 'headline' },
      h('span', { class: 'item' }, detail.item.name),
      h('span', { class: 'dest' }, flagEl(detail.country), ` ${destination?.name ?? detail.country}`),
      onToggleWatch
        ? h('button', {
            class: `watch${watched ? ' on' : ''}`,
            'aria-pressed': String(watched),
            title: watched ? 'Stop alerts for this item' : "Alert me when this restocks while I'm in this country, and when to leave",
            onclick: onToggleWatch,
          }, watched ? '★ Watching' : '☆ Watch')
        : null),
    h('dl', {}, [...rows, ...cashRows, ...profitRows].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    (marketPrice !== null || cashPrice !== null) && onCapacity
      ? h('label', { class: 'row small carry' }, 'Items you carry per trip',
          h('input', {
            type: 'number', min: '1', max: '500', step: '1', inputmode: 'numeric', value: capacity ?? '', placeholder: 'e.g. 29',
            'aria-label': 'Items you carry per trip',
            onchange: (e) => onCapacity(parseCapacity(e.target.value)),
          }))
      : null,
    // Next to the carry box, not inside the table: a control in the label column widens it and squeezes the numbers.
    marketPrice !== null && feePick ? h('label', { class: 'row small carry' }, 'Selling fee (for trip profit)', feePick) : null,
    cash ? h('div', { class: 'small' }, 'Cash to take: enough for a full load at the highest likely price. Only carry what you need — cash on you abroad can be mugged.') : null,
    marketPrice !== null ? h('div', { class: 'small' }, 'Profit per item is before selling fees; the trip total takes off the fee you pick below. ' + (detail.market?.source === 'itemmarket' ? 'Market price: recent Item Market average from Torn.' : 'Market values from Torn, updated hourly.')) : null,
    h('div', { class: 'restock' }, h('div', { class: 'section-title' }, 'Restock', h('span', { class: 'badge beta', title: 'Predictions are still being tested against real restocks' }, 'BETA')), ...restock),
    partial ? null : h('div', { class: `status ${stateClass}` }, stateLabel),
    ...(partial ? [] : leave),
    // Confidence is about the restock prediction, which doesn't apply while the shelf is stocked.
    inStock || partial ? null : h('div', { class: 'small' }, `Confidence: ${plan.confidence}. ${plan.reasons.join(' ')}`),
    price?.stale ? h('div', { class: 'small warn' }, 'Price data is more than 2 hours old.') : null,
  );
}

/** Owner dashboard (spec §27–28). Data comes from GET /api/admin/summary (admin-only on the server). */
export function adminView(summary, now) {
  if (!summary) return h('div', { class: 'small pad' }, 'Loading…');
  const u = summary.users;
  // YATA is recorded every minute; Prometheus only every 15 in lean mode, so it gets 15 extra minutes.
  const rec = summary.recorder.map((r) => {
    const late = recorderLateMinutes(r.lastRunAt, now - (r.provider === 'yata' ? 0 : PROMETHEUS_EVERY_MS));
    return h('div', { class: late !== null ? 'small error' : 'small' },
      `${late !== null ? '⚠️ STOPPED? ' : ''}${r.provider}: last run ${formatAge(r.lastRunAt, now)}, ${fmtQty(r.writesToday)} writes today${r.capped ? ' (CAPPED)' : ''}, ${r.emptyNow}/${r.shelves} shelves empty`);
  });
  const d = summary.data;
  const pred = summary.predictions ?? {};
  const accRows = [...summary.accuracy, ...summary.xanaxAccuracy.map((a) => ({ ...a, model: `Xanax ${a.country} · ${a.model}` }))];
  const accTable = accRows.length
    ? h('table', { class: 'tos' },
        h('tr', {}, ['Model', 'n', '±2m', '±5m', '±10m', '±15m', 'median'].map((t) => h('td', {}, t))),
        accRows.map((a) => h('tr', {}, [a.model, a.scored, pct(a.within2m), pct(a.within5m), pct(a.within10m), pct(a.within15m), `${a.medianErrorMinutes}m`].map((t) => h('td', {}, t)))))
    : h('div', { class: 'small' }, 'No predictions scored yet.');
  const problems = Object.values(summary.health?.open ?? {});
  return h('div', { class: 'admin' },
    h('div', { class: 'section-title' }, 'Health'),
    problems.length ? problems.map((p) => h('div', { class: 'small warn' }, `⚠️ ${p.message}`)) : h('div', { class: 'small' }, '✅ No problems'),
    ...(summary.health?.events ?? []).slice(0, 3).map((e) => h('div', { class: 'small' }, `${formatTct(e.at)} TCT — ${e.message}`)),
    h('div', { class: 'section-title' }, 'Users'),
    h('div', { class: 'small' }, `${u.total} players used it in the last 30 days`),
    h('div', { class: 'section-title' }, 'Recorder'),
    ...rec,
    h('div', { class: 'small' }, `${fmtQty(d.restocksToday)} restocks today · ${fmtQty(d.feedRowsRecorded)} history rows · shelves with 1+/5+/20+ cycles: ${d.shelvesWithHistory.atLeast1}/${d.shelvesWithHistory.atLeast5}/${d.shelvesWithHistory.atLeast20}`),
    h('div', { class: 'section-title' }, 'Predictions'),
    h('div', { class: 'small' }, `${fmtQty(pred.open ?? 0)} waiting · ${fmtQty(pred.scored ?? 0)} checked · ${fmtQty(pred.unverifiable ?? 0)} unverifiable (data gap)`),
    accTable,
    ...sightingsAdmin(summary.sightings),
    ...marketAdmin(summary.market, now),
  );
}

// Why a player's restock sighting wasn't used (server: classifySighting). "No feed restock nearby" is the
// one to look at: possibly a restock bought out between feed reports (owner review, 2026-09-29).
const SIGHTING_VERDICT = {
  'waiting': () => 'waiting for the feed',
  'too-wide': () => 'times too far apart',
  'near-feed': (v) => `feed restock ${v.offMin} min away`,
  'no-feed-restock': (v) => `⚠️ no feed restock nearby${v.nearestMin !== null ? ` (closest ${formatDuration(Math.round(v.nearestMin))})` : ''}: missed restock?`,
};

function sightingsAdmin(sg) {
  if (!sg) return [];
  return [
    h('div', { class: 'section-title' }, 'Restock sightings'),
    h('div', { class: 'small' }, `${fmtQty(sg.total)} from players (last 28 days) · ${fmtQty(sg.used)} sharpened a restock time · ${fmtQty(sg.unused)} unused`),
    sg.newestUnused.length
      ? h('table', { class: 'tos sightings' },
          h('tr', {}, ['Seen (TCT)', 'Shelf', 'Qty', 'Player', 'Why unused'].map((t) => h('td', {}, t))),
          sg.newestUnused.map((x) => h('tr', { class: x.verdict.kind === 'no-feed-restock' ? 'warn' : null }, [
            `${formatTct(x.emptyAt)}–${formatTct(x.stockedAt)}`,
            `${getDestination(x.country)?.name ?? x.country} · ${x.name}`,
            fmtQty(x.qty),
            String(x.tornUserId),
            (SIGHTING_VERDICT[x.verdict.kind] ?? (() => x.verdict.kind))(x.verdict),
          ].map((t) => h('td', {}, t)))))
      : h('div', { class: 'small' }, 'No unused sightings.'),
  ];
}

// Item Market average vs Torn market value (added 2026-09-26): Torn doesn't document how average_price is
// worked out, so the owner can compare the two here before trusting it.
function marketAdmin(m, now) {
  if (!m) return [];
  return [
    h('div', { class: 'section-title' }, 'Market prices'),
    h('div', { class: m.error ? 'small warn' : 'small' }, m.error ? `⚠️ ${m.error}` : `Torn market values: ${m.items} items, ${m.fetchedAt ? formatAge(m.fetchedAt, now) : 'never'}`),
    m.avgError ? h('div', { class: 'small warn' }, `⚠️ Item Market: ${m.avgError}`) : null,
    (m.averages ?? []).length
      ? h('table', { class: 'tos' },
          h('tr', {}, ['Item', 'Item Market avg', 'Market value', 'Diff'].map((t) => h('td', {}, t))),
          m.averages.map((a) => h('tr', {}, [a.name, fmtMoney(a.average), fmtMoney(a.marketValue),
            a.marketValue ? `${a.average >= a.marketValue ? '+' : '−'}${pct(Math.abs(a.average - a.marketValue) / a.marketValue)}` : '–'].map((t) => h('td', {}, t)))))
      : h('div', { class: 'small' }, 'No Item Market averages read yet.'),
  ];
}

/** Footer line with the whole-site track record, ours vs the simple timer. Empty until something is checked. */
export function accuracyLine(acc) {
  const models = acc?.models ?? [];
  // Report our model with the most evidence, not whichever has the best % on a handful of checks
  // (a brand-new model can show 80% on 5 checks, which would mislead).
  const ours = models.filter((m) => m.model !== acc.baseline).sort((a, b) => b.scored - a.scored)[0];
  const timer = models.find((m) => m.model === acc.baseline);
  if (!ours) return null;
  return h('div', { class: 'small accuracy-line' },
    `Checked so far: our predictions ${pct(ours.within5m)} within ±5 min (${ours.scored} checked)`,
    timer ? ` · simple timer ${pct(timer.within5m)} (${timer.scored})` : '');
}

/** Your recent trips (newest first). Stored only in this browser. */
export function tripsView(entries, getDestination) {
  if (!entries.length) return h('div', { class: 'small pad' }, 'Nothing yet. Trips appear here when you fly or land abroad with this script running. Stored only in your browser.');
  return h('ul', { class: 'trips small' }, entries.map((e) => {
    if (e.type === 'landed') {
      const d = getDestination(e.countryId);
      const inStock = (e.items ?? []).filter(([, qty]) => qty > 0).length;
      return h('li', {}, `${formatTct(e.at)} TCT — landed in `, d ? flagEl(d.id) : null, ` ${e.countryName}${e.capacity ? ` · carry ${e.capacity}` : ''} · ${inStock} of ${(e.items ?? []).length} items in stock`);
    }
    return h('li', {}, `${formatTct(e.at)} TCT — ${e.from} → ${e.to}, landing about ${tctWithLocal(e.arrivalAt)}`);
  }));
}
