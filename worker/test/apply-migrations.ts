import { applyD1Migrations, env, reset, type D1Migration } from 'cloudflare:test';
import { beforeEach } from 'vitest';
import type { Env as WorkerEnv } from '../src/env';

// Types `env` in tests as the Worker's own Env plus the test-only migrations binding.
declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

// Every test starts from a fresh, migrated database. The old vitest-pool-workers did this by itself
// (isolated storage per test); @cloudflare/vitest-plugin keeps data across tests in a file unless reset.
beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});
