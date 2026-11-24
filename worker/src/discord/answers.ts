// What the bot says for each command. Same engine and wording rules as the userscript's item card
// (userscript/src/ui/views.js): never "WILL restock at", always approximate with a window; land
// 1–5 min (up to +10 on slow-selling shelves) AFTER the restock (landingWindow); a later restock offered when the next one is out of reach.

import type { Env } from '../env';
import { HttpError } from '../lib/http';
import { planFlight, nextReachableRestock, landingWindow } from '../../../prediction-engine/src/flight.ts';
import { chanceStillStocked } from '../../../prediction-engine/src/depletion.ts';
import { bestTrips } from '../../../userscript/src/util/bestTrips.js';
import { profitEach, feeFor } from '../../../userscript/src/util/profit.js';
import { withWaitAim } from '../../../userscript/src/util/waitAim.js';
import { destination, methodLabel, type Destination } from './commands';
import { MSG } from './messages';
import { loadAccuracy, loadItem, loadPredictions, loadShelfLives, loadStock, type StockItem } from './data';
import { flightMinutes } from './travel';
import type { PlayerTravel } from './playerRoles';
import { DISCLAIMER, clip, duration, money, pct, qty, signedMoney, tct, when } from './format';

// Same as the item card: below this many checked predictions, a shelf's accuracy isn't worth quoting.
const MIN_SCORED_TO_SHOW = 10;
// Best trips counts the userscript's default 5% Item Market fee (owner dropped the per-player fee choice).
const BEST_TRIPS_FEE = feeFor('sale');

const travelLine = (t: PlayerTravel, flight: number) =>
  `${methodLabel(t.method)}${t.travelBook ? ' + 📘 book' : ''} · ${duration(flight)} flight`;
/** Same wording as the item card (userscript views.js landingText/aimText): never a negative minute count. */
function landTextFor(p: unknown): string {
  const w = landingWindow(p as never);
  return w.afterMin < 0 ? `land between ${-w.afterMin} min before and ${w.byMin} min after the restock` : `land ${w.afterMin}–${w.byMin} min after the restock`;
}
function aimLine(aim: { minutes: number; chance: number; cases: number; maxWaitMin?: number; typicalWaitMin?: number }): string {
  const odds = `found stock ${pct(aim.chance)} of the time in ${aim.cases} past guesses here`;
  if (!aim.maxWaitMin) return `-# 🎯 Aiming to land ${aim.minutes} min after the restock: that ${odds}.`;
  const where = aim.minutes < 0 ? `${-aim.minutes} min before the predicted restock` : aim.minutes === 0 ? 'right at the predicted restock' : `${aim.minutes} min after the predicted restock`;
  return `-# 🎯 Aiming to land ${where}, waiting up to ${aim.maxWaitMin} min (typically ${aim.typicalWaitMin ?? 0}) if it's late: that ${odds}. While you wait you stand abroad with cash (mugging risk).`;
}
const NO_ROLE_HINT = '-# Using Standard: pick how you fly in **Channels & Roles** for your own leave times.';

/** Finds an item on a country's shelves by id (autocomplete pick) or by name (typed text). */
export function findItem(items: StockItem[], input: string): StockItem | null {
  const id = Number(input);
  if (Number.isInteger(id)) {
    const byId = items.find((i) => i.id === id);
    if (byId) return byId;
  }
  const q = input.trim().toLowerCase();
  return items.find((i) => i.name.toLowerCase() === q) ?? items.find((i) => i.name.toLowerCase().includes(q)) ?? null;
}

async function countryShelves(env: Env, countryId: string) {
  const { countries } = await loadStock(env);
  return countries.find((c) => c.id === countryId) ?? null;
}

/** Autocomplete for /restock's item box: that country's items matching what's typed (max 25, Discord's limit). */
export async function itemChoices(env: Env, countryId: string | undefined, typed: string): Promise<{ name: string; value: string }[]> {
  const { countries } = await loadStock(env);
  const pool = countryId ? countries.filter((c) => c.id === countryId) : countries;
  const q = typed.trim().toLowerCase();
  const out: { name: string; value: string }[] = [];
  for (const c of pool) {
    // No country picked: the same item is offered once per country, and the value carries the country.
    const dest = countryId ? null : destination(c.id);
    for (const it of c.items) {
      if (q && !it.name.toLowerCase().includes(q)) continue;
      const label = dest ? `${it.name} · ${dest.flag} ${dest.name}` : it.name;
      out.push({ name: it.qty > 0 ? `${label} (${qty(it.qty)} in stock)` : `${label} (sold out)`, value: dest ? `${c.id}:${it.id}` : String(it.id) });
    }
  }
  // Sold-out items first: those are the ones people want a restock time for.
  return out.sort((a, b) => Number(a.name.endsWith('(sold out)') ? 0 : 1) - Number(b.name.endsWith('(sold out)') ? 0 : 1) || a.name.localeCompare(b.name)).slice(0, 25);
}

export interface RestockReply {
  text: string;
  /** Start of the player's leave window when they should wait first ("Leave at"), else null: no reminder to offer. */
  remindAt: number | null;
  /** The shelf the answer is about (for the reminder button), when one was found. */
  itemId?: number;
}
const noReminder = (text: string): RestockReply => ({ text, remindAt: null });

export const restockAnswer = async (env: Env, travel: PlayerTravel, countryId: string, itemInput: string, now = Date.now()) =>
  (await restockReply(env, travel, countryId, itemInput, now)).text;

/** maxWaitMin: the player's "Max wait abroad" for this answer (0 = don't wait). */
export async function restockReply(env: Env, travel: PlayerTravel, countryId: string, itemInput: string, now = Date.now(), maxWaitMin = 0): Promise<RestockReply> {
  const dest = destination(countryId);
  if (!dest) return noReminder(MSG.unknownCountry);
  const shelves = await countryShelves(env, countryId);
  const item = shelves ? findItem(shelves.items, itemInput) : null;
  if (!item) return noReminder(MSG.notSoldThere(dest.name, itemInput));
  const flight = flightMinutes(countryId, travel);
  if (!flight) return noReminder(MSG.noFlight(dest.name));

  let detail;
  try {
    detail = await loadItem(env, countryId, item.id);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) return noReminder(MSG.noItemData(item.name, dest.name));
    throw err;
  }
  const lines = [`${dest.flag} **${item.name}** · ${dest.name}`, `-# ${travelLine(travel, flight)}`];
  let remindAt: number | null = null;
  const inStock = (detail.current?.qty ?? 0) > 0;
  // The server sends an aim per wait choice (prediction.aims); this swaps in the player's, like the panel.
  const p = withWaitAim(detail.prediction, maxWaitMin);
  const noWaitPlan = maxWaitMin > 0 && p && !p.aims?.[String(maxWaitMin)];
  const stats = detail.stats;
  const serverConfidence = detail.confidence ? { confidence: detail.confidence.label, reasons: detail.confidence.reasons } : null;
  const plan = planFlight({ prediction: p, flightMinutes: flight, now, inStock, confidence: serverConfidence });

  if (inStock) {
    lines.push(`🟢 **In stock now:** ${qty(detail.current!.qty)} at ${money(detail.current!.price)}`);
    lines.push(`If you leave now you land ${when(plan.arriveIfLeaveNow)}. It may sell out before then.`);
    if (stats.lastRestockAt) {
      const already = Math.max(0, (now - stats.lastRestockAt) / 60_000);
      const c = stats.shelfLives?.length ? chanceStillStocked(stats.shelfLives, already + flight, already) : null;
      if (c) lines.push(`Chance it's still in stock when you land: **${pct(c.chance)}**`);
    }
  } else if (!p) {
    lines.push(
      stats.sellOutSeen === false
        ? 'Sold out. It was already empty when we started watching, so predictions start from its next sell-out.'
        : `Sold out. Not enough history to predict yet (${stats.restocksSeen} restocks seen here).`,
    );
  } else {
    lines.push(`🔮 **Restock ≈** ${when(p.optimal)}`);
    lines.push(`Likely between ${tct(p.earliest)}–${tct(p.latest)} TCT · Confidence: **${plan.confidence}**`);
    if (Math.abs(p.biasShiftMs ?? 0) >= 60_000) {
      lines.push(`-# Moved ${Math.round(Math.abs(p.biasShiftMs) / 60_000)} min ${p.biasShiftMs < 0 ? 'earlier: restocks here have been coming early' : 'later: restocks here have been coming late'}.`);
    }
    const later = plan.state === 'LATE' || plan.state === 'LOW_CONFIDENCE' ? nextReachableRestock({ prediction: p, cycle: stats.cycle, flightMinutes: flight, now }) : null;
    const landText = landTextFor(p);
    if (later) {
      const open = now >= later.departEarliest && now <= later.departLatest;
      lines.push('', `Too late for that one. **Next chance:** restock ≈ ${when(later.optimal)}`);
      lines.push(open ? `🟢 **LEAVE NOW**: you land ${when(plan.arriveIfLeaveNow)}` : `⏳ **Leave at** ${when(later.departOptimal)}`);
      if (!open) remindAt = later.departEarliest;
      lines.push(`-# Leave between ${tct(later.departEarliest)}–${tct(later.departLatest)} TCT to ${landText}. Less certain: ${later.restocksAhead + 1} restocks ahead, using the usual ${duration(stats.cycle!.medianMinutes)} gap.`);
    } else if (plan.state === 'WAIT') {
      lines.push('', `⏳ **Leave at** ${when(plan.departOptimal!)}`, `-# Leave between ${tct(plan.departEarliest!)}–${tct(plan.departLatest!)} TCT to ${landText}.`);
      remindAt = plan.departEarliest!;
    } else if (plan.state === 'FLIGHT_WINDOW_OPEN') {
      lines.push('', `🟢 **LEAVE NOW**: you land ${when(plan.arriveIfLeaveNow)}`, `-# Leaving by ${tct(plan.departLatest!)} TCT lets you ${landText}.`);
    } else if (plan.state === 'LOW_CONFIDENCE') {
      lines.push('', `⚠️ **Low confidence.** ${plan.departOptimal && plan.departOptimal > now ? `If you go anyway, leave at ${when(plan.departOptimal)}.` : 'Too little history to plan a flight.'}`);
    } else {
      lines.push('', '🔴 Too late: you would land too long after this restock.');
    }
    if (p.aim) lines.push(aimLine(p.aim));
    if (noWaitPlan) lines.push("-# Not enough checked guesses here to plan a wait yet, so this is the don't-wait advice.");
    const acc = detail.accuracy;
    if (acc && acc.scored >= MIN_SCORED_TO_SHOW) lines.push(`-# Accuracy here: ${pct(acc.within5m)} within ±5 min (${acc.scored} checked, typical miss ${acc.medianErrorMinutes} min).`);
  }
  if (!travel.methodChosen) lines.push(NO_ROLE_HINT);
  lines.push(DISCLAIMER);
  return { text: clip(lines.join('\n')), remindAt, itemId: item.id };
}

export async function stockAnswer(env: Env, countryId: string, now = Date.now()): Promise<string> {
  const dest: Destination | null = destination(countryId);
  if (!dest) return MSG.unknownCountry;
  const shelves = await countryShelves(env, countryId);
  if (!shelves) return MSG.noStockData(dest.name);
  const ageMin = (now - shelves.updatedAt) / 60_000;
  const rows = shelves.items
    .map((it) => ({ it, each: profitEach(it.marketPrice, it.price) as number | null }))
    .sort((a, b) => (b.each ?? -Infinity) - (a.each ?? -Infinity));
  const lines = [`${dest.flag} **${dest.name}** · updated ${duration(ageMin)} ago${shelves.stale ? ' ⚠️ old data' : ''}`];
  for (const { it, each } of rows) {
    const stock = it.qty > 0 ? `${qty(it.qty)} in stock` : '**sold out**';
    lines.push(`• **${it.name}**: ${stock} · ${money(it.price)}${each !== null ? ` · ${signedMoney(each)} each` : ''}`);
  }
  lines.push('-# Profit each = Torn market value − price here, before selling fees. `/restock` for restock times.');
  return clip(lines.join('\n'));
}

export async function bestTripsAnswer(env: Env, travel: PlayerTravel, now = Date.now(), maxWaitMin = 0): Promise<string> {
  const [stock, all, lives] = await Promise.all([loadStock(env), loadPredictions(env), loadShelfLives(env)]);
  const preds = { shelves: all.shelves.map((s) => ({ ...s, prediction: withWaitAim(s.prediction, maxWaitMin) })) };
  // bestTrips.js's JSDoc lists only some of its options, so TypeScript would reject the rest.
  const rows = (bestTrips as (o: Record<string, unknown>) => any[])({
    countries: stock.countries,
    predictions: new Map(preds.shelves.map((s) => [`${s.country}:${s.itemId}`, s])),
    shelfLives: new Map(lives.shelves.map((s) => [`${s.country}:${s.itemId}`, s])),
    method: travel.method,
    capacity: null,
    now,
    flightMinutesFor: (countryId: string) => {
      const m = flightMinutes(countryId, travel);
      if (!m) throw new Error('no flight time'); // bestTrips skips countries it can't time
      return m;
    },
    limit: 8,
    fee: BEST_TRIPS_FEE,
  });
  const lines = [`✈️ **Best trips if you leave now** · ${methodLabel(travel.method)}${travel.travelBook ? ' + 📘 book' : ''}${maxWaitMin ? ` · waiting up to ${maxWaitMin} min` : ''}`];
  if (rows.length === 0) lines.push('Nothing profitable should still be in stock when you land. Try again in a few minutes.');
  rows.forEach((r, i) => {
    const d = destination(r.country);
    const status = r.kind === 'restock'
      ? `🔮 sold out now, restock ≈ ${tct(r.restockAt)} TCT (${String(r.confidence).toLowerCase()} confidence)`
      : `${qty(r.qty)} in stock${r.landingChance != null ? `, ${pct(r.landingChance)} chance still there when you land` : ''}`;
    lines.push(`**${i + 1}. ${d?.flag ?? ''} ${r.name}** (${d?.name ?? r.country}): ${signedMoney(r.each)} each · ${money(r.perHour)}/h per item · fly ${duration(r.flightMinutes)}\n-# ${status}`);
  });
  lines.push('-# Profit after a 5% Item Market fee. Stock can sell out while you fly.');
  if (!travel.methodChosen) lines.push(NO_ROLE_HINT);
  lines.push(DISCLAIMER);
  return clip(lines.join('\n'));
}

export async function accuracyAnswer(env: Env): Promise<string> {
  const { models, baseline } = await loadAccuracy(env);
  const ours = models.filter((m) => m.model !== baseline && m.scored > 0).sort((a, b) => b.within5m - a.within5m)[0];
  const base = models.find((m) => m.model === baseline);
  if (!ours) return MSG.noAccuracy;
  const lines = [
    '📊 **How good are the restock predictions?**',
    `Our best model: **${pct(ours.within5m)} within ±5 min** of the real restock (${qty(ours.scored)} checked, typical miss ${ours.medianAbsErrorMin} min).`,
    `The predicted window was right **${pct(ours.windowHitRate)}** of the time.`,
  ];
  if (base?.scored) lines.push(`-# For comparison, a simple timer (the usual gap between restocks): ${pct(base.within5m)} within ±5 min.`);
  lines.push('-# Every prediction is scored automatically when the shelf really restocks.');
  return lines.join('\n');
}
