// One-command release: tests → build → deploy the Worker → check it live → commit + tag.
// The GreasyFork upload stays manual (it needs the owner's GreasyFork sign-in).
//
//   1. bump "version" in package.json
//   2. npm run release
//
// Order matters (2026-10-15): the Worker must be live BEFORE players get a new script. v0.26.0 sat
// built-but-undeployed for a week and predictions vanished for signed-out players. So the deploy is
// part of the release, and the release fails loudly if the live API doesn't answer as expected.

import { execSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const API_BASE = 'https://tfsfa-api.flightadvisor.workers.dev';
const GREASYFORK = 'https://greasyfork.org/en/scripts/597089-torn-foreign-stock-flight-advisor';
const OUTFILE = 'dist/torn-foreign-stock-advisor.user.js';
// Cloudflare-fronted sites can 403 runtimes' default user agents.
const UA = { 'User-Agent': 'tfsfa-release-script' };

const run = (cmd, opts = {}) => execSync(cmd, { stdio: 'inherit', ...opts });
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();
const step = (msg) => console.log(`\n=== ${msg} ===`);
function fail(msg) {
  console.error(`\n❌ ${msg}`);
  process.exit(1);
}

/** true when a is a higher x.y.z version than b. */
function isNewer(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

async function getJson(url) {
  const res = await fetch(url, { headers: UA });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The checks that would have caught the 2026-10-15 bug: predictions public and present. */
async function checkLive() {
  const preds = await getJson(`${API_BASE}/api/predictions`);
  if (!Array.isArray(preds.shelves) || preds.shelves.length === 0) throw new Error('/api/predictions has no shelves');
  const item = await getJson(`${API_BASE}/api/item?country=jap&item=206`);
  if (item.premiumRequired) throw new Error('/api/item still says premiumRequired (old Worker?)');
  if (!('prediction' in item)) throw new Error('/api/item has no prediction field');
  return { shelves: preds.shelves.length, xanaxPredicted: item.prediction !== null };
}

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const version = pkg.version;
console.log(`Releasing v${version}`);

step('1/6 Version check');
try {
  const live = (await getJson(`${GREASYFORK}.json`)).version;
  if (!isNewer(version, live)) fail(`package.json is ${version} but GreasyFork already has ${live}. Bump "version" in package.json first.`);
  console.log(`GreasyFork has ${live} → releasing ${version}`);
} catch (err) {
  // GreasyFork being down shouldn't block a release; the tag check below still guards repeats.
  console.warn(`⚠️ Couldn't read the GreasyFork version (${err.message}). Carrying on.`);
}
if (out(`git tag --list v${version}`)) fail(`Tag v${version} already exists. Bump "version" in package.json first.`);
const pending = out('git status --short');
console.log(pending ? `These changes will be committed as v${version}:\n${pending}` : 'No uncommitted changes.');

step('2/6 Tests');
try {
  run('npm test');
  run('npx tsc --noEmit', { cwd: 'worker' });
} catch {
  fail('Tests or type check failed. Nothing was deployed.');
}

step('3/6 Build userscript');
try {
  run('node scripts/build-userscript.mjs --release', { env: { ...process.env, API_BASE } });
} catch {
  fail('Userscript build failed. Nothing was deployed.');
}

step('4/6 Deploy Worker');
try {
  // New tables first: code that reads a missing table fails for every player. Already-applied
  // migrations are skipped, so this is a no-op on most releases. Wrangler may ask to confirm.
  run('npx wrangler d1 migrations apply tfsfa --remote', { cwd: 'worker' });
} catch {
  fail('Database migration failed. Nothing was deployed. Check the SQL in database/migrations.');
}
try {
  run('npx wrangler deploy', { cwd: 'worker' });
} catch {
  fail('wrangler deploy failed. The old Worker is still live. Is wrangler logged in? (npx wrangler login)');
}

step('5/6 Check the live API');
let result = null;
let lastErr = null;
// A fresh deploy can take a few seconds to reach every Cloudflare location.
for (let attempt = 1; attempt <= 4 && !result; attempt++) {
  try {
    result = await checkLive();
  } catch (err) {
    lastErr = err;
    if (attempt < 4) await sleep(5000);
  }
}
if (!result) fail(`Live API check failed: ${lastErr.message}\n   Undo the deploy with:  cd worker && npx wrangler rollback`);
console.log(`✅ Live: ${result.shelves} shelves with predictions; Japan Xanax ${result.xanaxPredicted ? 'has a prediction' : 'has none right now (in stock or too little history)'}.`);

step('6/6 Commit + tag');
if (pending) {
  run('git add -A');
  run(`git commit -q -m "v${version} release"`);
}
run(`git tag v${version}`);
console.log(`Tagged v${version}.`);

console.log(`
🎉 Server is live with v${version}. Last step, by hand:
   1. Open ${GREASYFORK}/versions/new
   2. Upload ${OUTFILE}
   3. If the description changed, paste docs/greasyfork-description.md
`);
