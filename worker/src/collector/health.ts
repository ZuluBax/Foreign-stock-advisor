// Recorder health: notices problems the same day and (optionally) pings a Discord webhook.
// State lives in collector_state under provider 'health' and is written only when something
// changes, so a healthy minute costs one read and no writes.

import type { Env } from '../env';
import type { FeedResult } from './feeds';

export const HEALTH_ROW = 'health';
const FEED_DOWN_AFTER_MS = 10 * 60_000;
const STALE_AFTER_MS = 30 * 60_000;
const MISSED_RUNS_AFTER_MS = 10 * 60_000;
const RESEND_EVERY_MS = 6 * 3_600_000;

export interface HealthState {
  failingSince: Record<string, number>;
  /** Open problems: kind -> { since, lastAlertAt, message } */
  open: Record<string, { since: number; lastAlertAt: number | null; message: string }>;
  /** Recent one-off events (e.g. missed runs), newest first, max 20. */
  events: { at: number; message: string }[];
}

export const emptyHealth = (): HealthState => ({ failingSince: {}, open: {}, events: [] });

export async function loadHealth(db: D1Database): Promise<HealthState> {
  const row = await db.prepare(`SELECT state_json FROM collector_state WHERE provider = 'health'`).first<{ state_json: string }>();
  if (!row) return emptyHealth();
  try {
    return { ...emptyHealth(), ...JSON.parse(row.state_json) };
  } catch {
    return emptyHealth();
  }
}

const fmt = (t: number) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

/** Works out which problems are happening now from this run's results. Pure: easy to test. */
export function evaluate(summary: Record<string, FeedResult>, prev: HealthState, now: number) {
  const failingSince = { ...prev.failingSince };
  const problems: Record<string, string> = {};
  const events: { at: number; message: string }[] = [];

  for (const [provider, r] of Object.entries(summary)) {
    if (r.error) failingSince[provider] ??= now;
    else delete failingSince[provider];
    const since = failingSince[provider];
    if (since !== undefined && now - since >= FEED_DOWN_AFTER_MS) {
      problems[`feed_down:${provider}`] = `${provider} feed has failed since ${fmt(since)} (last error: ${r.error}).`;
    }
    if (r.capped) problems.capped = `Daily D1 write cap reached — recording paused until 00:00 UTC.`;
  }

  const yata = summary.yata;
  if (yata && !yata.error && yata.newestReportAt && now - yata.newestReportAt > STALE_AFTER_MS) {
    problems.stale = `No new YATA stock reports since ${fmt(yata.newestReportAt)}.`;
  }
  // The recorder can't report runs that never happened (e.g. killed for CPU); it notices afterwards.
  const prevRun = yata?.prevRunAt;
  if (prevRun && now - prevRun > MISSED_RUNS_AFTER_MS) {
    // "Nothing saved" has two causes: the cron stopped (16:24–17:19 on 2026-09-24), or it ran but YATA
    // failed every time (03:06–03:16 and 13:57–14:08 that day). Cloudflare's cron history tells them apart.
    events.push({ at: now, message: `Recorder saved nothing between ${fmt(prevRun)} and ${fmt(now)} (cron stopped, or YATA failing) — history has a gap.` });
  }
  return { failingSince, problems, events };
}

async function notify(env: Env, fetcher: typeof fetch, message: string) {
  if (!env.ALERT_WEBHOOK_URL) return;
  try {
    await fetcher(env.ALERT_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `🛫 **Foreign Stock Advisor** — ${message}`.slice(0, 1900) }),
      signal: AbortSignal.timeout(5000),
    });
  } catch (err) {
    console.error('alert webhook failed', err instanceof Error ? err.message : String(err));
  }
}

export async function checkHealth(env: Env, summary: Record<string, FeedResult>, now: number, fetcher: typeof fetch = fetch) {
  const prev = await loadHealth(env.DB);
  const { failingSince, problems, events } = evaluate(summary, prev, now);
  const next: HealthState = { failingSince, open: {}, events: [...events, ...prev.events].slice(0, 20) };
  let changed = events.length > 0 || JSON.stringify(failingSince) !== JSON.stringify(prev.failingSince);

  for (const [kind, message] of Object.entries(problems)) {
    const was = prev.open[kind];
    const due = !was || was.lastAlertAt === null || now - was.lastAlertAt >= RESEND_EVERY_MS;
    if (due) await notify(env, fetcher, `⚠️ ${message}`);
    next.open[kind] = { since: was?.since ?? now, lastAlertAt: due && env.ALERT_WEBHOOK_URL ? now : was?.lastAlertAt ?? null, message };
    if (!was || due) changed = true;
  }
  for (const [kind, was] of Object.entries(prev.open)) {
    if (!problems[kind]) {
      await notify(env, fetcher, `✅ Resolved: ${was.message}`);
      changed = true;
    }
  }
  for (const e of events) await notify(env, fetcher, `⚠️ ${e.message}`);

  if (changed) {
    await env.DB.prepare(
      `INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('health', ?1, ?2)
       ON CONFLICT (provider) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
    ).bind(JSON.stringify(next), now).run();
  }
  return next;
}
