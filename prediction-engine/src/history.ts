// Turns stored feed_runs rows (see database/migrations/0003) back into sightings for the engine.
// Shared by the Worker API and scripts/export-d1.mjs so both read history the same way.

import type { Snapshot } from './types.ts';

export interface FeedRunRow {
  provider: string;
  qty: number;
  price: number;
  first_seen_at: number;
  prev_last_seen_at: number | null;
  kind?: string;
}

export interface HistorySnapshot extends Snapshot {
  /** Rebuilt "last seen" point: empty/stocked status is exact; qty/price copied from the row before. */
  derived?: boolean;
}

/** Rows must be for ONE shelf and ONE provider. Order doesn't matter. */
export function runsToSnapshots(rows: FeedRunRow[]): HistorySnapshot[] {
  const sorted = [...rows].sort((a, b) => a.first_seen_at - b.first_seen_at);
  const out: HistorySnapshot[] = [];
  let before: HistorySnapshot | null = null;
  for (const r of sorted) {
    if (before && r.prev_last_seen_at && r.prev_last_seen_at > before.t) {
      out.push({ t: r.prev_last_seen_at, qty: before.qty, provider: r.provider, derived: true });
    }
    const snap: HistorySnapshot = { t: r.first_seen_at, qty: r.qty, price: r.price, provider: r.provider };
    out.push(snap);
    before = snap;
  }
  return out;
}
