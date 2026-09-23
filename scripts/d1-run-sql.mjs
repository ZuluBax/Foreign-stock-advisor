// Runs a .sql file (one statement per line) against the remote D1 database.
//
//   node scripts/d1-run-sql.mjs data/d1/backfill.sql
//
// Why not `wrangler d1 execute --file`? That uses Cloudflare's D1 import API, which the
// wrangler OAuth login on this machine isn't allowed to call (Authentication error 10000,
// 2026-09-23). --command works, so statements are sent in batches that way instead, calling
// wrangler through node directly (a shell would split the SQL and treat ">" as a redirect).

import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const file = process.argv[2];
if (!file) throw new Error('usage: node scripts/d1-run-sql.mjs <file.sql>');
const require = createRequire(new URL('../worker/package.json', import.meta.url));
const WRANGLER = join(dirname(require.resolve('wrangler/package.json')), 'bin', 'wrangler.js');
const MAX_BATCH_CHARS = 20_000; // stay well under Windows' ~32k command-line limit

const stmts = readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('--'));
let batch = [];
let size = 0;
let done = 0;
function flush() {
  if (!batch.length) return;
  execFileSync(process.execPath, [WRANGLER, 'd1', 'execute', 'tfsfa', '--remote', '--command', batch.join(' ')], { cwd: 'worker', stdio: 'pipe' });
  done += batch.length;
  batch = [];
  size = 0;
}
for (const s of stmts) {
  if (s.length > MAX_BATCH_CHARS) throw new Error(`statement too long for one command (${s.length} chars)`);
  if (size + s.length > MAX_BATCH_CHARS) flush();
  batch.push(s);
  size += s.length;
}
flush();
console.log(`Executed ${done} statements from ${file}`);
