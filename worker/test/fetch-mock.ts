// Stand-in for the `fetchMock` that @cloudflare/vitest-pool-workers had and @cloudflare/vitest-plugin
// dropped. Same rules as before: no real network, each mocked reply is used once, and a reply a test
// set up but never used fails that test (it means the code didn't call what we expected).
import { vi } from 'vitest';

type Reply = { origin: string; path: string; status: number; body: string };
const pending: Reply[] = [];

/** Every outbound fetch must match a reply set up with mockFetchOnce, or it throws. */
export function blockNetwork(): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const i = pending.findIndex((r) => r.origin === url.origin && r.path === url.pathname + url.search);
    if (i < 0) throw new Error(`Test made an unmocked network call: ${url}`);
    const [reply] = pending.splice(i, 1);
    return new Response(reply!.body, { status: reply!.status });
  });
}

/** One reply for a GET/POST to origin + path (path includes any query string, matched exactly). */
export function mockFetchOnce(origin: string, path: string, status: number, body: string): void {
  pending.push({ origin, path, status, body });
}

export function assertNoPendingMocks(): void {
  const unused = pending.splice(0);
  if (unused.length) throw new Error(`Mocked replies never used: ${unused.map((r) => r.origin + r.path).join(', ')}`);
}
