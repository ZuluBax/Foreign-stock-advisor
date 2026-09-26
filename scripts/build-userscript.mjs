// Bundles userscript/src into one readable (unminified) .user.js file.
// GreasyFork rejects minified/obfuscated code, so keep minify off.
//
//   node scripts/build-userscript.mjs            -> dev build, talks to local `wrangler dev`
//   API_BASE=https://x.workers.dev node scripts/build-userscript.mjs --release

import { build } from 'esbuild';
import { readFile, mkdir } from 'node:fs/promises';

const release = process.argv.includes('--release');
const apiBase = process.env.API_BASE ?? (release ? null : 'http://127.0.0.1:8787');
if (!apiBase) throw new Error('Release builds need API_BASE set to the deployed Worker URL');
const apiHost = new URL(apiBase).hostname;
if (release && !apiBase.startsWith('https://')) throw new Error('Release API_BASE must be https');

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

const banner = `// ==UserScript==
// @name         Torn Foreign Stock Flight Advisor${release ? '' : ' (DEV)'}
// @namespace    tfsfa
// @version      ${pkg.version}
// @description  Foreign-market stock, prices and restock timing for Torn City. Informational only — never travels, buys or sells for you.
// @license      MIT
// @antifeature  payment Optional Premium (not on sale yet): restock predictions and flight planning. Stock, prices and price estimates are free.
// @antifeature  tracking Not your browsing. Only trip reports (on by default, switch off in Settings): when you land abroad, your flight type/times and what that shop showed are sent to this script's own server to check restock predictions, and deleted after 28 days. Full details in the description.
// @match        https://www.torn.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_notification
// @connect      ${apiHost}
// @noframes
// ==/UserScript==
//
// MIT License — Copyright (c) 2026 Torn player [3954550]. Full text: LICENSE in the source repo.
// Flag images: Twemoji v15.1.0 © Twitter/X and contributors, CC-BY 4.0 (https://github.com/jdecked/twemoji).
// Stock data: YATA (yata.yt) and Prometheus (prombot.co.uk), used with their owners' permission.
`;

await mkdir('dist', { recursive: true });
const outfile = `dist/torn-foreign-stock-advisor${release ? '' : '.dev'}.user.js`;
await build({
  entryPoints: ['userscript/src/main.js'],
  bundle: true,
  format: 'iife',
  target: 'es2020',
  minify: false,
  legalComments: 'none',
  banner: { js: banner },
  // __VERSION__ comes from package.json, the same source as @version above, so they always match.
  define: { __API_BASE__: JSON.stringify(apiBase), __VERSION__: JSON.stringify(pkg.version) },
  outfile,
});
console.log(`Built ${outfile} -> ${apiBase}`);
