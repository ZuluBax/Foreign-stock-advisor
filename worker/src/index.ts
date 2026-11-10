import type { Env } from './env';
import { HttpError, errorResponse, json, readJsonObject } from './lib/http';
import { LEGACY_PLAN, authenticate, exchangeApiKey } from './auth/sessions';
import { getConfig } from './routes/config';
import { collectFeeds } from './collector/feeds';
import { getItem, getStock } from './routes/stock';
import { REFRESH_EVERY_MIN, getAccuracy, refreshAccuracy } from './routes/accuracy';
import { getAdminSummary } from './routes/admin';
import { getAllPredictions } from './routes/predictions';
import { getShelfLives } from './routes/shelfLives';
import { reportTrip } from './routes/trips';
import { reportSighting } from './routes/sightings';
import { handleDiscordInteraction } from './discord/interactions';
import { REMINDER_CRON, sendDueReminders } from './discord/reminders';
import { discordDm } from './discord/rest';

type Handler = (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>;

const ADMIN_MIN_INTERVAL_MS = 30_000;
const adminCache = new Map<string, { at: number; body: string }>();

// Pass-through routes say `=> await fn(...)`, not `=> fn(...)`: a bad request makes fn reject at once, and
// `await` catches that straight away instead of a tick later (which counts as an unhandled rejection).
const routes: Record<string, Handler> = {
  'GET /api/health': async () => json({ ok: true, service: 'tfsfa-api', time: Date.now() }),

  'GET /api/config': async (_req, env) => await getConfig(env),

  // Note: the Cache API is a no-op on *.workers.dev, so these hit D1 every time until the Worker
  // moves to a custom domain. Reads are cheap (Free: 5M rows/day); revisit if traffic grows.
  'GET /api/stock': async (req, env) => await getStock(env, new URL(req.url)),

  'GET /api/item': async (req, env) => await getItem(env, new URL(req.url)),

  'GET /api/accuracy': async (_req, env) => await getAccuracy(env),

  // Every empty shelf's restock prediction in one call — for the panel's Best trips list.
  'GET /api/predictions': async (_req, env) => await getAllPredictions(env),

  // How long stock lasts after each shelf's restocks (free) — Best trips' "still in stock when you land".
  'GET /api/shelf-lives': async (_req, env) => await getShelfLives(env),

  'POST /api/auth/validate': async (req, env) => {
    if (env.AUTH_LIMITER) {
      const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
      const { success } = await env.AUTH_LIMITER.limit({ key: `auth:${ip}` });
      if (!success) throw new HttpError(429, 'rate_limited', 'Too many sign-in attempts. Wait a minute.');
    }
    const body = await readJsonObject(req);
    return json(await exchangeApiKey(env, body.apiKey));
  },

  'GET /api/user': async (req, env) => {
    const u = await authenticate(env, req);
    return json({ user: { tornUserId: u.tornUserId, ...LEGACY_PLAN, isAdmin: u.isAdmin } });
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
  'POST /api/trips': async (req, env) => await reportTrip(env, await authenticate(env, req), await readJsonObject(req)),

  // A restock seen live on a player's open shop page (same 'Share trip reports' switch as trips).
  'POST /api/sightings': async (req, env) => await reportSighting(env, await authenticate(env, req), await readJsonObject(req)),

  // Discord slash commands (community server bot, docs/discord-plan.md). Signature-checked inside.
  'POST /discord/interactions': async (req, env) => await handleDiscordInteraction(req, env),
};

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    const handler = routes[`${req.method} ${url.pathname}`];
    try {
      // A person who opens a wrong address in a browser gets a friendly page (owner request 2026-09-26);
      // the userscript (JSON) still gets the plain error below.
      if (!handler && req.method === 'GET' && (req.headers.get('Accept') ?? '').includes('text/html')) return notFoundPage();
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
  async scheduled(controller, env, ctx): Promise<void> {
    // Discord "Remind me" DMs run on their own trigger (see wrangler.jsonc), whether or not the recorder is on.
    if (controller.cron === REMINDER_CRON) {
      ctx.waitUntil(
        sendDueReminders(env, env.DISCORD_BOT_TOKEN ? discordDm(env.DISCORD_BOT_TOKEN) : null).then((s) => {
          if (s.sent || s.blocked || s.retry || s.expired || s.moved) console.log('discord reminders', s);
        }),
      );
      // On this light trigger, not the recorder's: that one is near the Free plan's CPU limit per run.
      if (new Date(controller.scheduledTime).getUTCMinutes() % REFRESH_EVERY_MIN === 7) {
        ctx.waitUntil(refreshAccuracy(env).catch((err) => console.warn('accuracy refresh failed', err)));
      }
      return;
    }
    if (env.COLLECTOR_ENABLED !== 'true') return;
    ctx.waitUntil(
      collectFeeds(env).then((s) => {
        const failed = Object.entries(s).filter(([, v]) => v.error);
        if (failed.length) console.warn('feed collection errors', Object.fromEntries(failed));
      }),
    );
  },
} satisfies ExportedHandler<Env>;

/** Friendly 404 for browsers. Self-contained: no scripts, no outside files. */
function notFoundPage(): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>404 — Lost abroad</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #14161b; color: #e8e8ea;
         font: 16px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; padding: 16px; box-sizing: border-box; }
  main { max-width: 440px; text-align: center; }
  .plane { font-size: 64px; display: inline-block; animation: fly 4s ease-in-out infinite; }
  @keyframes fly { 0%, 100% { transform: translate(-12px, 0) rotate(-4deg); } 50% { transform: translate(12px, -8px) rotate(4deg); } }
  @media (prefers-reduced-motion: reduce) { .plane { animation: none; } }
  h1 { font-size: 28px; margin: 8px 0; }
  p { color: #a9acb5; margin: 8px 0; }
  .tag { display: inline-block; margin-top: 12px; padding: 4px 10px; border-radius: 999px; background: #232733; color: #5b9dff; font-size: 13px; }
</style></head>
<body><main>
  <div class="plane" aria-hidden="true">✈️</div>
  <h1>404 — Lost abroad</h1>
  <p>This page flew to Mexico, bought 29 plushies, and never came back.</p>
  <p>Nothing to see here: the Foreign Stock Flight Advisor lives in your Torn tab, not at this address.</p>
  <span class="tag">Torn Foreign Stock Flight Advisor</span>
</main></body></html>`;
  return new Response(html, { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } });
}
