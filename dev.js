// Local play without Supabase: node dev.js, then open http://localhost:3000 in a few tabs.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { respond, memoryStore } from './supabase/functions/play/handler.js';
const store = memoryStore(), port = process.env.PORT || 3000;
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', woff2: 'font/woff2' };
http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://x');
  if (req.method === 'POST') {
    let raw = ''; for await (const c of req) raw += c;
    const [status, body] = await respond(raw, store);
    res.writeHead(status, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(body));
  }
  if (pathname === '/config.js') return res.end(`window.CROSSPATCH = { url: '', key: '', dev: true };`);
  const name = pathname === '/' ? 'index.html' : pathname.slice(1);
  if (!/^[\w.-]+$/.test(name)) { res.writeHead(404); return res.end(); }
  try { const f = await readFile(new URL('./web/' + name, import.meta.url)); res.writeHead(200, { 'Content-Type': types[name.split('.').pop()] || 'text/plain' }); res.end(f); }
  catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, () => console.log(`Shamrock Scramble (local) at http://localhost:${port}`));
