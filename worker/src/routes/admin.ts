// Owner dashboard data (spec §27–28). Admin-only; checked on the server from ADMIN_TORN_IDS.

import type { Env } from '../env';
import { isAdmin, type AuthedUser } from '../auth/sessions';
import { HttpError, json } from '../lib/http';
import { emptyState, parseRestocks, type CollectorState } from '../collector/feeds';
import { loadHealth } from '../collector/health';
import { loadMarket } from '../collector/market';
import { loadPayments, paymentsEnabled } from '../collector/payments';
import { classifySighting } from '../collector/sightings';
import { median } from '../../../prediction-engine/src/index.ts';

const DAY_MS = 86_400_000;
const ACCURACY_SAMPLE = 5_000; // newest scored predictions used for the accuracy table
const UNUSED_SIGHTINGS_SHOWN = 20;

export { isAdmin };

function accuracyOf(errors: number[]) {
  const abs = errors.map(Math.abs);
  const within = (s: number) => abs.filter((e) => e <= s).length / abs.length;
  return {
    scored: abs.length,
    within2m: within(120),
    within5m: within(300),
    within10m: within(600),
    within15m: within(900),
    meanErrorMinutes: Math.round((abs.reduce((a, b) => a + b, 0) / abs.length / 60) * 10) / 10,
    medianErrorMinutes: Math.round((median(abs) / 60) * 10) / 10,
    // Positive = restock came after our time (players waited); negative = it came early (missed).
    medianSignedMinutes: Math.round((median(errors) / 60) * 10) / 10,
  };
}

export async function getAdminSummary(env: Env, user: AuthedUser, now = Date.now()): Promise<Response> {
  if (!user.isAdmin) throw new HttpError(403, 'not_admin', 'Admins only.');
  const dayStart = Date.parse(new Date(now).toISOString().slice(0, 10));

  const [users, subs, states, shelves, scored, outcomes, runs, sightingCounts, unusedSightings] = await env.DB.batch([
    env.DB.prepare('SELECT COUNT(*) AS n FROM users'),
    env.DB.prepare(
      `SELECT COUNT(DISTINCT user_id) AS premium, COUNT(DISTINCT CASE WHEN expires_at <= ?2 THEN user_id END) AS expiring
       FROM subscriptions WHERE status = 'active' AND expires_at > ?1`,
    ).bind(now, now + 7 * DAY_MS),
    env.DB.prepare(`SELECT provider, state_json, updated_at FROM collector_state WHERE provider NOT IN ('health', 'market', 'payments')`),
    env.DB.prepare('SELECT country, torn_item_id, restocks_json FROM shelf_stats'),
    env.DB.prepare(`SELECT country, torn_item_id, model, error_s FROM prediction_log WHERE outcome = 'scored' ORDER BY id DESC LIMIT ?`).bind(ACCURACY_SAMPLE),
    env.DB.prepare(`SELECT outcome, COUNT(*) AS n FROM prediction_log GROUP BY outcome`),
    // MAX(id) reads one row; COUNT(*) would read the whole table.
    env.DB.prepare('SELECT MAX(id) AS n FROM feed_runs'),
    // Players' restock sightings (kept 28 days, so the table stays small).
    env.DB.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(used), 0) AS used FROM restock_sightings'),
    env.DB.prepare(
      `SELECT s.country, s.torn_item_id, s.empty_at, s.stocked_at, s.qty, u.torn_user_id FROM restock_sightings s
       JOIN users u ON u.id = s.user_id WHERE s.used = 0 ORDER BY s.stocked_at DESC LIMIT ?`,
    ).bind(UNUSED_SIGHTINGS_SHOWN),
  ]);

  const totalUsers = (users!.results[0] as { n: number }).n;
  const sub = subs!.results[0] as { premium: number; expiring: number };

  let names: Record<string, string> = {}; // item names, for the market price comparison
  const recorder = (states!.results as { provider: string; state_json: string; updated_at: number }[]).map((r) => {
    let s: CollectorState;
    try {
      s = { ...emptyState(), ...JSON.parse(r.state_json) };
    } catch {
      s = emptyState();
    }
    if (r.provider === 'yata') names = s.names;
    const reports = Object.values(s.countries);
    return {
      provider: r.provider,
      lastRunAt: r.updated_at,
      writesToday: s.day === new Date(now).toISOString().slice(0, 10) ? s.writes : 0,
      capped: s.capped,
      shelves: Object.keys(s.shelves).length,
      emptyNow: Object.values(s.shelves).filter(([q]) => q === 0).length,
      newestReportAt: reports.length ? Math.max(...reports) : null,
    };
  });

  let restocksToday = 0;
  const depth = { atLeast1: 0, atLeast5: 0, atLeast20: 0 };
  const restockTimes = new Map<string, number[]>(); // for judging unused sightings
  for (const r of shelves!.results as { country: string; torn_item_id: number; restocks_json: string }[]) {
    const list = parseRestocks(r.restocks_json);
    restockTimes.set(`${r.country}:${r.torn_item_id}`, list.map((x) => x.at));
    restocksToday += list.filter((x) => x.at >= dayStart).length;
    const withEmpty = list.filter((x) => x.emptyMs !== null).length;
    if (withEmpty >= 1) depth.atLeast1++;
    if (withEmpty >= 5) depth.atLeast5++;
    if (withEmpty >= 20) depth.atLeast20++;
  }

  const rows = scored!.results as { country: string; torn_item_id: number; model: string; error_s: number }[];
  const byModel = new Map<string, number[]>();
  const xanax = new Map<string, number[]>();
  for (const r of rows) {
    byModel.set(r.model, [...(byModel.get(r.model) ?? []), r.error_s]);
    if (r.torn_item_id === 206) xanax.set(`${r.country}|${r.model}`, [...(xanax.get(`${r.country}|${r.model}`) ?? []), r.error_s]);
  }

  return json(
    {
      generatedAt: now,
      users: { total: totalUsers, premium: sub.premium, free: totalUsers - sub.premium, expiringIn7Days: sub.expiring },
      recorder,
      data: {
        feedRowsRecorded: (runs!.results[0] as { n: number | null }).n ?? 0,
        restocksToday,
        shelvesWithHistory: depth,
      },
      predictions: Object.fromEntries((outcomes!.results as { outcome: string; n: number }[]).map((r) => [r.outcome, r.n])),
      accuracy: [...byModel].map(([model, errs]) => ({ model, ...accuracyOf(errs) })),
      xanaxAccuracy: [...xanax].map(([k, errs]) => {
        const [country, model] = k.split('|');
        return { country, model, ...accuracyOf(errs) };
      }),
      // Unused sightings, newest first, with why each wasn't used: "no feed restock nearby" ones may be
      // restocks bought out between feed reports (owner review, 2026-09-29).
      sightings: (() => {
        const c = sightingCounts!.results[0] as { total: number; used: number };
        const unused = (unusedSightings!.results as { country: string; torn_item_id: number; empty_at: number; stocked_at: number; qty: number; torn_user_id: number }[]).map((r) => ({
          country: r.country,
          itemId: r.torn_item_id,
          name: names[r.torn_item_id] ?? `Item ${r.torn_item_id}`,
          emptyAt: r.empty_at,
          stockedAt: r.stocked_at,
          qty: r.qty,
          tornUserId: r.torn_user_id,
          verdict: classifySighting({ emptyAt: r.empty_at, stockedAt: r.stocked_at }, restockTimes.get(`${r.country}:${r.torn_item_id}`) ?? [], now),
        }));
        return { total: c.total, used: c.used, unused: c.total - c.used, newestUnused: unused };
      })(),
      health: await loadHealth(env.DB),
      market: await (async () => {
        const m = await loadMarket(env.DB);
        if (!m) return { fetchedAt: null, items: 0, error: env.TORN_MARKET_KEY ? null : 'No TORN_MARKET_KEY secret set', averages: [], avgError: null };
        // Item Market average next to Torn market value, newest first: lets the owner judge the new source.
        const averages = Object.entries(m.avg ?? {})
          .sort(([, a], [, b]) => b.at - a.at)
          .slice(0, 8)
          .map(([id, a]) => ({ id: Number(id), name: names[id] ?? `Item ${id}`, average: a.p, marketValue: m.prices?.[id] ?? null, at: a.at }));
        return { fetchedAt: m.fetchedAt || null, items: Object.keys(m.prices ?? {}).length, error: m.error, averages, avgError: m.avgError ?? null };
      })(),
      payments: await (async () => {
        const p = await loadPayments(env.DB);
        const status = paymentsEnabled(env) ? 'on' : env.PAYMENTS_ENABLED === 'true' ? 'on, but no TORN_PAYMENT_KEY secret' : 'off';
        return { status, lastOkAt: p?.lastOkAt ?? null, error: p?.error ?? null, creditedTotal: p?.creditedTotal ?? 0, unmatched: p?.unmatched ?? [] };
      })(),
    },
    200,
    { 'Cache-Control': 'private, no-store' },
  );
}
