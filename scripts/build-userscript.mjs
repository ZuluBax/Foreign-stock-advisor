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
// @description  Foreign-market stock info for Torn City. Informational only — never travels, buys or sells for you.
// @license      UNLICENSED
// @match        https://www.torn.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @connect      ${apiHost}
// @noframes
// ==/UserScript==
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
  define: { __API_BASE__: JSON.stringify(apiBase) },
  outfile,
});
console.log(`Built ${outfile} -> ${apiBase}`);
