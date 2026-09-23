// DEV ONLY. Lets you see the userscript panel end-to-end without torn.com or a real key.
//   1. npm run dev:worker          (wrangler dev on :8787, with .dev.vars from worker/.dev.vars.example)
//   2. npm run build && node scripts/dev-harness.mjs
//   3. open http://127.0.0.1:5173
// Serves a fake "Torn page" that loads the built dev userscript with GM_* shims,
// proxies /api/* to the local Worker (the shim stands in for GM_xmlhttpRequest's
// cross-origin access), and stubs Torn's /v2/user/basic so sign-in works offline.
// Stub key: DEVdevDEVdev0001 -> player 1000001. Any other key -> Torn error 2.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const PORT = 5173;
// WORKER / SCRIPT env vars let the same harness preview the release build against the live API:
//   WORKER=https://tfsfa-api.flightadvisor.workers.dev SCRIPT=dist/torn-foreign-stock-advisor.user.js node scripts/dev-harness.mjs
const WORKER = process.env.WORKER ?? 'http://127.0.0.1:8787';
const SCRIPT = process.env.SCRIPT ?? 'dist/torn-foreign-stock-advisor.dev.user.js';
const STUB_KEY = 'DEVdevDEVdev0001';

const page = (script) => `<!doctype html><html><head><meta charset="utf-8"><title>Fake Torn page</title>
<style>body{margin:0;background:#191919;color:#ddd;font:14px Arial;min-height:100vh}header{background:#333;padding:12px 20px}</style></head>
<body><header>TORN (dev harness — not the real site)</header><main style="padding:20px">Page content…</main>
<script>
const P='tfsfa-dev:';
window.GM_getValue=(k,d)=>{const v=localStorage.getItem(P+k);return v===null?d:JSON.parse(v)};
window.GM_setValue=(k,v)=>localStorage.setItem(P+k,JSON.stringify(v));
window.GM_deleteValue=(k)=>localStorage.removeItem(P+k);
window.GM_xmlhttpRequest=(o)=>{fetch(o.url.replace(${JSON.stringify(WORKER)},''),{method:o.method,headers:o.headers,body:o.data})
  .then(async r=>o.onload({status:r.status,responseText:await r.text()})).catch(()=>o.onerror())};
</script>
<script>${script.replace(/<\/script/gi, '<\\/script')}</script></body></html>`;

createServer(async (req, res) => {
  try {
    if (req.url === '/') {
      const script = await readFile(SCRIPT, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page(script));
    } else if (req.url === '/torn-stub/v2/user/basic') {
      const key = (req.headers.authorization ?? '').replace(/^ApiKey /, '');
      const body = key === STUB_KEY
        ? { profile: { id: 1000001, name: 'DevPlayer', level: 1, gender: 'Male', status: {} } }
        : { error: { code: 2, error: 'Incorrect key' } };
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    } else if (req.url.startsWith('/api/')) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const upstream = await fetch(WORKER + req.url, {
        method: req.method,
        headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => ['content-type', 'authorization', 'accept'].includes(k))),
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      res.writeHead(upstream.status, { 'Content-Type': upstream.headers.get('content-type') ?? 'application/json' }).end(await upstream.text());
    } else {
      res.writeHead(404).end();
    }
  } catch (err) {
    res.writeHead(502).end(String(err));
  }
}).listen(PORT, '127.0.0.1', () => console.log(`Dev harness on http://127.0.0.1:${PORT}`));
