export interface Env {
  DB: D1Database;
  AUTH_LIMITER?: RateLimit;
  TORN_API_BASE: string;
  SESSION_TTL_DAYS: string;
  API_KEY_PEPPER: string;
  /** "true" records every foreign item; otherwise only drugs/flowers/plushies (free-tier friendly). */
  RECORD_ALL_ITEMS?: string;
  /** "true" turns on the per-minute feed recorder. Needs the Workers Paid plan (see wrangler.jsonc). */
  COLLECTOR_ENABLED?: string;
}
