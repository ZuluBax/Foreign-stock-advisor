export interface Env {
  DB: D1Database;
  AUTH_LIMITER?: RateLimit;
  TORN_API_BASE: string;
  SESSION_TTL_DAYS: string;
  API_KEY_PEPPER: string;
  /** Every foreign item is recorded unless this is "false" (then only drugs/flowers/plushies). */
  RECORD_ALL_ITEMS?: string;
  /** "true" turns on the per-minute feed recorder. */
  COLLECTOR_ENABLED?: string;
  /** "lean" (default, Free-plan friendly) or "full" (every change; Workers Paid). */
  COLLECTOR_MODE?: string;
  /** Hard cap on D1 rows the recorder writes per UTC day. Default 60000. */
  DAILY_WRITE_BUDGET?: string;
  /** Torn item ids whose predictions are moved by their shelf's usual miss (e.g. "206"). Empty = off. */
  BIAS_SHIFT_ITEMS?: string;
  /** Secret: owner's Public-only Torn API key, used hourly for item market values (profit). */
  TORN_MARKET_KEY?: string;
  /** Comma-separated Torn player ids who can see the admin dashboard. */
  ADMIN_TORN_IDS?: string;
  /** Secret: Discord webhook URL for recorder alerts. Optional; without it alerts only show in admin. */
  ALERT_WEBHOOK_URL?: string;
  /** Discord application's public key (hex, Developer Portal → General Information). Unset = bot off. */
  DISCORD_PUBLIC_KEY?: string;
  /** Role id that YATA verification gives. Set = only members with it can use the bot. Unset = open. */
  DISCORD_VERIFIED_ROLE_ID?: string;
  /** Role ids players pick in Discord Onboarding / "Channels & Roles" (not secret; set in wrangler.jsonc). */
  DISCORD_ROLE_STANDARD?: string;
  DISCORD_ROLE_AIRSTRIP?: string;
  DISCORD_ROLE_PRIVATE?: string;
  DISCORD_ROLE_BUSINESS?: string;
  DISCORD_ROLE_BOOK?: string;
  /** Secret: the bot's token. Needed only to DM "Remind me" reminders; unset = no Remind-me button. */
  DISCORD_BOT_TOKEN?: string;
  /** Counted requests per player per TCT day (discord/usage.ts). Default 20. */
  DISCORD_DAILY_LIMIT?: string;
  /** Comma-separated role ids with no daily limit (mods). Server admins never have one. */
  DISCORD_UNLIMITED_ROLE_IDS?: string;
}
