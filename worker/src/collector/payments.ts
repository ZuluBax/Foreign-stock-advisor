// Xanax payments: players send Xanax to the owner in Torn, and Torn writes an event on the owner's
// account. Every 5 minutes we read those events with the owner's LIMITED key (TORN_PAYMENT_KEY
// secret; /user/events needs Limited — /user/log would need a Full key, which we avoid) and add
// Premium days to the sender. Torn staff confirmed item payments are allowed (2026-09-23).
//
// Event wording, copied from the owner's real events (2026-09-23), raw with striptags=false:
//   You were sent some Xanax from <a href="https://www.torn.com/profiles.php?XID=3693337">MR_SPEAKER</a>
//   You were sent 2x Xanax from <a href="https://www.torn.com/profiles.php?XID=3693337">MR_SPEAKER</a>
// "some" means exactly 1 (the owner checked the log: 1 was sent). No XID link = anonymous: can't
// credit anyone, so it is only recorded for the admin page and handled by hand.
//
// Safety: each Torn event id is credited at most once (UNIQUE(provider, reference) in subscriptions),
// so re-reading overlapping pages can never double-credit.

import type { Env } from '../env';

export const PAYMENTS_ROW = 'payments';
export const PAYMENT_PROVIDER = 'torn_xanax';
const DAY_MS = 86_400_000;
const CHECK_EVERY_MS = 5 * 60_000;
const OVERLAP_S = 10 * 60; // re-read the last 10 minutes each time; duplicates are ignored by event id
const MAX_PAGES = 5; // 100 events per page; more than 500 events in 5 minutes means something odd
const MAX_QTY = 1000; // a sanity cap per event, so a parsing surprise can't hand out years of Premium

export interface PaymentsState {
  /** Newest event time (Torn seconds) already processed. Set to "now" on the very first run: no back-pay. */
  cursor: number;
  lastAttemptAt: number;
  lastOkAt: number | null;
  error: string | null;
  creditedTotal: number;
  /** Newest first, max 20: Xanax arrivals we could not credit (anonymous, odd wording, too many). */
  unmatched: { id: string; at: number; text: string }[];
}

export interface XanaxPayment {
  qty: number;
  senderId: number;
}

const PAYMENT_RE =
  /^You were sent (some|(\d{1,3}(?:,\d{3})*|\d+)x) Xanax from <a href="https?:\/\/(?:www\.)?torn\.com\/profiles\.php\?XID=(\d+)">/;

/** Reads one raw (HTML) Torn event. Returns null for anything that isn't a creditable Xanax gift. */
export function parseXanaxPayment(event: string): XanaxPayment | null {
  const m = PAYMENT_RE.exec(event);
  if (!m) return null;
  const qty = m[1] === 'some' ? 1 : Number(m[2]!.replace(/,/g, ''));
  const senderId = Number(m[3]);
  if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY || !Number.isInteger(senderId) || senderId <= 0) return null;
  return { qty, senderId };
}

/** A Xanax arrival we saw but can't credit (e.g. sent anonymously). Worth showing the owner. */
const looksLikeXanaxGift = (event: string) => /^You were sent\b.*\bXanax\b/.test(event);

export async function loadPayments(db: D1Database): Promise<PaymentsState | null> {
  const row = await db.prepare('SELECT state_json FROM collector_state WHERE provider = ?').bind(PAYMENTS_ROW).first<{ state_json: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.state_json);
  } catch {
    return null;
  }
}

export const paymentsEnabled = (env: Env) => env.PAYMENTS_ENABLED === 'true' && Boolean(env.TORN_PAYMENT_KEY);
export const daysPerXanax = (env: Env) => {
  const d = Number(env.DAYS_PER_XANAX);
  return Number.isInteger(d) && d > 0 ? d : 15;
};
/** Yearly deal (owner, 2026-09-24): this many Xanax in ONE send = 365 days. 0 turns the deal off. */
export const xanaxPerYear = (env: Env) => {
  if (env.XANAX_PER_YEAR === undefined) return 20;
  const n = Number(env.XANAX_PER_YEAR);
  return Number.isInteger(n) && n >= 0 ? n : 20;
};
const DAYS_PER_YEAR = 365;

/**
 * Premium days for one send: every full XANAX_PER_YEAR = 365 days, the rest DAYS_PER_XANAX each
 * (20 = 365, 25 = 365 + 75, 40 = 730). Per send only: separate sends are not added together,
 * because each Torn event is credited on its own (and can't be re-credited later).
 */
export function premiumDays(env: Env, qty: number): number {
  const perYear = xanaxPerYear(env);
  if (!perYear) return qty * daysPerXanax(env);
  return Math.floor(qty / perYear) * DAYS_PER_YEAR + (qty % perYear) * daysPerXanax(env);
}

/** How to pay, for the panel — null while payments are off, so it never offers a dead option. */
export const paymentInfo = (env: Env) =>
  paymentsEnabled(env)
    ? { recipientId: Number(env.PAYMENT_RECIPIENT_ID), recipientName: env.PAYMENT_RECIPIENT_NAME ?? '', daysPerXanax: daysPerXanax(env), xanaxPerYear: xanaxPerYear(env) }
    : null;

/**
 * Adds premiumDays(qty) for one Torn event. Days stack after any Premium the player already
 * has. The payer may never have signed in yet, so their user row is created here if needed.
 * Returns false when this event was already credited.
 */
export async function creditPayment(env: Env, eventId: string, pay: XanaxPayment, now: number): Promise<boolean> {
  const user = await env.DB.prepare(
    `INSERT INTO users (torn_user_id, created_at, last_seen_at) VALUES (?1, ?2, ?2)
     ON CONFLICT (torn_user_id) DO UPDATE SET torn_user_id = excluded.torn_user_id
     RETURNING id`,
  )
    .bind(pay.senderId, now)
    .first<{ id: number }>();
  if (!user) throw new Error('could not create payer user row');
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO subscriptions (user_id, torn_user_id, plan, status, started_at, expires_at, provider, reference, created_at)
     SELECT ?1, ?2, 'premium', 'active', s.start, s.start + ?3, ?4, ?5, ?6
     FROM (SELECT MAX(?6, COALESCE((SELECT MAX(expires_at) FROM subscriptions WHERE user_id = ?1 AND status = 'active'), 0)) AS start) s`,
  )
    .bind(user.id, pay.senderId, premiumDays(env, pay.qty) * DAY_MS, PAYMENT_PROVIDER, `event:${eventId}`, now)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

type TornEvent = { id: string; timestamp: number; event: string };

async function fetchEvents(env: Env, from: number, fetcher: typeof fetch): Promise<TornEvent[]> {
  const base = env.TORN_API_BASE.replace(/\/$/, '');
  const all: TornEvent[] = [];
  let to: number | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = `${base}/user/events?striptags=false&limit=100&from=${from}${to ? `&to=${to}` : ''}`;
    // Key in a header, not the URL, so it can't end up in logs.
    const res = await fetcher(url, {
      headers: { Authorization: `ApiKey ${env.TORN_PAYMENT_KEY}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const body: any = await res.json();
    if (body?.error) throw new Error(`Torn API error ${body.error.code}: ${body.error.error}`);
    const events = body?.events;
    if (!Array.isArray(events)) throw new Error('Torn /user/events: missing "events"');
    const valid = events.filter((e: any) => typeof e?.id === 'string' && Number.isInteger(e?.timestamp) && typeof e?.event === 'string');
    all.push(...valid);
    if (valid.length < 100) break;
    // Newest first: keep paging back to just before the oldest event on this page.
    const oldest = Math.min(...valid.map((e: TornEvent) => e.timestamp));
    if (oldest <= from) break;
    to = oldest; // may repeat events at that exact second; duplicates are harmless
  }
  return all;
}

/** Checks for new Xanax payments when due. Never throws: the stock recorder must keep running. */
export async function checkPaymentsIfDue(env: Env, now = Date.now(), fetcher: typeof fetch = fetch) {
  if (!paymentsEnabled(env)) return { skipped: 'payments off' };
  const prev = await loadPayments(env.DB);
  if (prev && now - prev.lastAttemptAt < CHECK_EVERY_MS) return { skipped: 'not due' };

  const nowS = Math.floor(now / 1000);
  const next: PaymentsState = prev
    ? { ...prev, lastAttemptAt: now, error: null }
    : { cursor: nowS, lastAttemptAt: now, lastOkAt: null, error: null, creditedTotal: 0, unmatched: [] };
  let credited = 0;
  try {
    const events = await fetchEvents(env, Math.max(0, next.cursor - OVERLAP_S), fetcher);
    const seenUnmatched = new Set(next.unmatched.map((u) => u.id));
    // Oldest first, so stacked days are added in the order the Xanax arrived.
    for (const e of [...events].sort((a, b) => a.timestamp - b.timestamp)) {
      if (!prev && e.timestamp < nowS) continue; // first run: start from now, don't pay out history
      const pay = parseXanaxPayment(e.event);
      if (pay) {
        if (await creditPayment(env, e.id, pay, now)) credited++;
      } else if (looksLikeXanaxGift(e.event) && !seenUnmatched.has(e.id)) {
        next.unmatched = [{ id: e.id, at: e.timestamp * 1000, text: e.event.replace(/<[^>]*>/g, '').slice(0, 200) }, ...next.unmatched].slice(0, 20);
        seenUnmatched.add(e.id);
      }
      next.cursor = Math.max(next.cursor, e.timestamp);
    }
    next.lastOkAt = now;
    next.creditedTotal += credited;
  } catch (err) {
    // Keep the cursor where it was, so the next check re-reads the same window.
    next.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  await env.DB.prepare(
    `INSERT INTO collector_state (provider, state_json, updated_at) VALUES (?1, ?2, ?3)
     ON CONFLICT (provider) DO UPDATE SET state_json = excluded.state_json, updated_at = excluded.updated_at`,
  ).bind(PAYMENTS_ROW, JSON.stringify(next), now).run();
  return { credited, error: next.error };
}
