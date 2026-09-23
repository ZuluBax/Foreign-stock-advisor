import { applyD1Migrations, env } from 'cloudflare:test';

declare module 'cloudflare:test' {
  interface ProvidedEnv {
    DB: D1Database;
    TEST_MIGRATIONS: D1Migration[];
    API_KEY_PEPPER: string;
    TORN_API_BASE: string;
    SESSION_TTL_DAYS: string;
  }
}

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
