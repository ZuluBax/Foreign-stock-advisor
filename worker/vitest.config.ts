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
              // Test-only key pair; the private half is in test/discord.test.ts. Not the real app's key.
              DISCORD_PUBLIC_KEY: '3c6981bcfa4ff3fa2009a3124365b320eb1c8dfeed6e8460a5dc3c0aa8a6d8d6',
              DISCORD_VERIFIED_ROLE_ID: '111',
              DISCORD_ROLE_STANDARD: '201',
              DISCORD_ROLE_AIRSTRIP: '202',
              DISCORD_ROLE_PRIVATE: '203',
              DISCORD_ROLE_BUSINESS: '204',
              DISCORD_ROLE_BOOK: '205',
            },
          },
        },
      },
    },
  };
});
