import type { Env } from './env';
import { HttpError, errorResponse, json, readJsonObject } from './lib/http';
import { authenticate, exchangeApiKey } from './auth/sessions';
import { getConfig } from './routes/config';
import { collectFeeds } from './collector/feeds';
import { getItem, getStock } from './routes/stock';
import { setTesterPlan } from './routes/tester';
import { getAccuracy } from './routes/accuracy';
import { getAdminSummary } from './routes/admin';
import { getAllPredictions } from './routes/predictions';
import { paymentInfo } from './collector/payments';
import { reportTrip } from './routes/trips';

type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

const ADMIN_MIN_INTERVAL_MS = 30_000;
const adminCache = new Map<string, { at: number; body: string }>();

const routes: Record<string, Handler> = {
  'GET /api/health': async () => json({ ok: true, service: 'tfsfa-api', time: Date.now() }),

  'GET /api/config': async (_req, env) => getConfig(env),

  // Note: the Cache API is a no-op on *.workers.dev, so these hit D1 every time until the Worker
  // moves to a custom domain. Reads are cheap (Free: 5M rows/day); revisit if traffic grows.
  'GET /api/stock': async (req, env) => getStock(env, new URL(req.url)),

  'GET /api/item': async (req, env) => getItem(env, req, new URL(req.url)),

  'GET /api/accuracy': async (_req, env) => getAccuracy(env),

  // Every empty shelf's restock prediction in one call (Premium) — for the panel's Best trips list.
  'GET /api/predictions': async (req, env) => getAllPredictions(env, req),

  'POST /api/auth/validate': async (req, env) => {
    if (env.AUTH_LIMITER) {
      const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
      const { success } = await env.AUTH_LIMITER.limit({ key: `auth:${ip}` });
      if (!success) throw new HttpError(429, 'rate_limited', 'Too many sign-in attempts. Wait a minute.');
    }
    const body = await readJsonObject(req);
    return json({ ...(await exchangeApiKey(env, body.apiKey)), payment: paymentInfo(env) });
  },

  'GET /api/user': async (req, env) => {
    const u = await authenticate(env, req);
    return json({ user: { tornUserId: u.tornUserId, subscriptionStatus: u.subscriptionStatus, subscriptionExpiresAt: u.subscriptionExpiresAt, promo: !!u.promo, isTester: u.isTester, isAdmin: u.isAdmin }, payment: paymentInfo(env) });
  },

  // A client bug (userscript v0.4.1) re-requested this ~10x/second in a loop. Each call reads a lot
  // of D1, and the Free plan blocks ALL D1 on the account past 5M reads/day. So a caller gets a
  // saved copy for 30 s without touching D1 at all — even before authenticating.
  'GET /api/admin/summary': async (req, env) => {
    const key = req.headers.get('Authorization') ?? '';
    const hit = adminCache.get(key);
    if (hit && Date.now() - hit.at < ADMIN_MIN_INTERVAL_MS) {
      return new Response(hit.body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store' } });
    }
    const res = await getAdminSummary(env, await authenticate(env, req));
    const body = await res.text();
    if (adminCache.size > 50) adminCache.clear(); // tiny, per-isolate, best effort
    adminCache.set(key, { at: Date.now(), body });
    return new Response(body, res);
  },

  // The player's userscript reports a landing abroad (their "share trip reports" switch is on).
  'POST /api/trips': async (req, env) => reportTrip(env, await authenticate(env, req), await readJsonObject(req)),

  'POST /api/tester/plan': async (req, env) => setTesterPlan(env, await authenticate(env, req), await readJsonObject(req)),
};

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const handler = routes[`${req.method} ${url.pathname}`];
    try {
      if (!handler) throw new HttpError(404, 'not_found', 'No such endpoint.');
      return await handler(req, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err);
      // Unknown failure: log details server-side only, return a generic message.
      console.error('unhandled', { path: url.pathname, err: err instanceof Error ? err.stack : String(err) });
      return errorResponse(new HttpError(500, 'internal', 'Something went wrong.'));
    }
  },

  // Every minute: record the public foreign-stock feeds for the prediction engine.
  // Off unless COLLECTOR_ENABLED=true. Write volume depends on COLLECTOR_MODE (lean ≈ 35k D1 rows/day,
  // full ≈ 290k) and is hard-capped by DAILY_WRITE_BUDGET — see collector/feeds.ts.
  async scheduled(_event, env, ctx): Promise<void> {
    if (env.COLLECTOR_ENABLED !== 'true') return;
    ctx.waitUntil(
      collectFeeds(env).then((s) => {
        const failed = Object.entries(s).filter(([, v]) => v.error);
        if (failed.length) console.warn('feed collection errors', Object.fromEntries(failed));
      }),
    );
  },
} satisfies ExportedHandler<Env>;
