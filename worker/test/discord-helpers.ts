// Shared by the Discord tests: signed interaction requests and a small synthetic Japan dataset.
import { env } from 'cloudflare:workers';

// Test-only private key matching DISCORD_PUBLIC_KEY in vitest.config.ts. Not the real app's key.
const TEST_PRIVATE_PKCS8 = 'MC4CAQAwBQYDK2VwBCIEIOTeFpTbR2WvjfdjwCwIbvUH0pb77W1N+b92QEzqr7Bp';

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sign(timestamp: string, body: string): Promise<string> {
  const der = Uint8Array.from(atob(TEST_PRIVATE_PKCS8), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(timestamp + body)));
}

export async function signedRequest(payload: unknown, { tamper = false } = {}): Promise<Request> {
  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await sign(timestamp, body);
  return new Request('https://api.test/discord/interactions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature-Ed25519': signature, 'X-Signature-Timestamp': timestamp },
    body: tamper ? body.replace('}', ',"x":1}') : body,
  });
}

const MIN = 60_000;

// Synthetic test data only (same shape as stock.test.ts): Japan Xanax sold out 30 min ago after
// 5 restocks that each followed a 2h empty spell; Japan Axe and Canada Xanax in stock.
export async function seedJapan(NOW: number) {
  const soldOut = NOW - 30 * MIN;
  const state = {
    countries: { jap: NOW - 2 * MIN, can: NOW - 2 * MIN },
    shelves: { 'jap:206': [0, 830000], 'jap:8': [5, 4200], 'can:206': [120, 860000] },
    names: { 206: 'Xanax', 8: 'Axe' },
    published: {},
    snapshotSlot: 0,
    day: '',
    writes: 0,
    capped: false,
    spells: { 'jap:206': soldOut },
    lastLogged: {},
    predictSlot: 0,
  };
  await env.DB.prepare(`INSERT INTO collector_state (provider, state_json, updated_at) VALUES ('yata', ?, ?)`).bind(JSON.stringify(state), NOW).run();
  const restocks = [5, 4, 3, 2, 1].map((h) => [NOW - h * 5 * 60 * MIN, 120 * MIN]);
  await env.DB.prepare(`INSERT INTO shelf_stats (country, torn_item_id, restocks_json, updated_at) VALUES ('jap', 206, ?, ?)`).bind(JSON.stringify(restocks), NOW).run();
  for (const [at, qty] of [[NOW - 5 * 60 * MIN, 300], [soldOut, 0]]) {
    await env.DB.prepare(
      `INSERT INTO feed_runs (provider, country, torn_item_id, qty, price, first_seen_at, prev_last_seen_at, kind) VALUES ('yata', 'jap', 206, ?, 830000, ?, NULL, 'change')`,
    ).bind(qty, at).run();
  }
}

/**
 * seedJapan plus enough checked guesses for Japan Xanax to have a landing aim per "Max wait abroad" choice
 * (same synthetic shape as stock.test.ts: 20 restocks 2 h apart, stock lasting 10 min, guesses missed by `errs` min in turn; + = the restock came later than guessed).
 */
export async function seedJapanWithAims(NOW: number, errs = [0, 6, 12]) {
  await seedJapan(NOW);
  const restocks = Array.from({ length: 20 }, (_, i) => [NOW - (20 - i) * 120 * MIN, 110 * MIN]);
  await env.DB.prepare(`UPDATE shelf_stats SET restocks_json = ? WHERE country = 'jap' AND torn_item_id = 206`).bind(JSON.stringify(restocks)).run();
  for (const [i, [actual]] of restocks.entries()) {
    const err = errs[i % errs.length]!;
    const optimal = actual! - err * MIN;
    await env.DB.prepare(
      `INSERT INTO prediction_log (country, torn_item_id, model, made_at, empty_since, optimal_at, earliest_at, latest_at, sample_size, outcome, actual_at, error_s, resolved_at)
       VALUES ('jap', 206, 'empty-conditional', ?1, ?1, ?2, ?2, ?2, 5, 'scored', ?3, ?4, ?3)`,
    ).bind(optimal - 60 * MIN, optimal, actual, err * 60).run();
  }
}
