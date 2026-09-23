export interface Env {
  DB: D1Database;
  AUTH_LIMITER?: RateLimit;
  TORN_API_BASE: string;
  SESSION_TTL_DAYS: string;
  API_KEY_PEPPER: string;
  /** Every foreign item is recorded unless this is "false" (then only drugs/flowers/plushies). */
  RECORD_ALL_ITEMS?: string;
  /** "true" turns on the per-minute feed recorder. Needs the Workers Paid plan (see wrangler.jsonc). */
  COLLECTOR_ENABLED?: string;
}
