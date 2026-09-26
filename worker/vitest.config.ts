import path from 'node:path';
import { defineWorkersConfig, readD1Migrations } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig(async () => {
  const migrations = await readD1Migrations(path.join(__dirname, '../database/migrations'));
  return {
    test: {
      setupFiles: ['./test/apply-migrations.ts'],
      poolOptions: {
        workers: {
          singleWorker: true,
          wrangler: { configPath: './wrangler.jsonc' },
          miniflare: {
            bindings: {
              TEST_MIGRATIONS: migrations,
              API_KEY_PEPPER: 'test-pepper-test-pepper-test-pepper-0123',
              TORN_API_BASE: 'https://torn.test/v2',
              // The deployed free-Premium period would make every test user Premium; tests that
              // want it set it themselves (see promo tests in api.test.ts).
              FREE_PREMIUM_UNTIL: '',
            },
          },
        },
      },
    },
  };
});
