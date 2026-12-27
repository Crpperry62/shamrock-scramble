// Supabase Edge Function: the only thing allowed to read or change a room.
import { respond } from './handler.js';

const URL_ = Deno.env.get('SUPABASE_URL')!;
const secrets = Deno.env.get('SUPABASE_SECRET_KEYS');
const KEY: string = (secrets && JSON.parse(secrets)['default']) || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const headers: Record<string, string> = { apikey: KEY, 'Content-Type': 'application/json' };
if (KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${KEY}`;   // older JWT-style keys

async function db(path: string, method = 'GET', body?: unknown, prefer = 'return=representation') {
  const r = await fetch(`${URL_}/rest/v1/${path}`, {
    method, headers: { ...headers, Prefer: prefer }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`Database ${method} failed: ${r.status} ${await r.text()}`);
  const text = await r.text();
  return text ? JSON.parse(text) : null;
}
const enc = encodeURIComponent;

const store = {
  async load(code: string) {
    const [row] = await db(`crosspatch_rooms?code=eq.${enc(code)}&select=version,state,crosspatch_seen(player,seen_at)`);
    if (!row) return null;
    const seen = Object.fromEntries(row.crosspatch_seen.map((s: { player: string; seen_at: string }) => [s.player, Date.parse(s.seen_at)]));
    return { version: row.version, state: row.state, seen };
  },
  async insert(code: string, state: unknown) {
    const day = new Date(Date.now() - 24 * 3600_000).toISOString();
    await db(`crosspatch_rooms?updated_at=lt.${enc(day)}`, 'DELETE', undefined, 'return=minimal');
    const rows = await db('crosspatch_rooms?on_conflict=code', 'POST', { code, state }, 'resolution=ignore-duplicates,return=representation');
    return rows.length === 1;
  },
  async save(code: string, version: number, state: unknown) {
    const rows = await db(`crosspatch_rooms?code=eq.${enc(code)}&version=eq.${version}&select=code`, 'PATCH',
      { state, version: version + 1, updated_at: new Date().toISOString() });
    return rows.length === 1;
  },
  async seen(code: string, player: string, at: number) {
    await db('crosspatch_seen', 'POST', { room: code, player, seen_at: new Date(at).toISOString() }, 'resolution=merge-duplicates,return=minimal');
  },
  async notify(channel: string, version: number) {
    // Only a nudge: browsers also poll, so a failure here must not fail the move.
    try {
      const r = await fetch(`${URL_}/realtime/v1/api/broadcast`, {
        method: 'POST', headers, body: JSON.stringify({ messages: [{ topic: channel, event: 'changed', payload: { version } }] }),
      });
      if (!r.ok) console.error('Broadcast failed', r.status, await r.text()); else await r.body?.cancel();
    } catch (e) { console.error('Broadcast failed', e); }
  },
};

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return Response.json({ error: 'Not allowed' }, { status: 405, headers: cors });
  const [status, body] = await respond(await req.text(), store);
  return Response.json(body, { status: status as number, headers: { ...cors, 'Cache-Control': 'no-store' } });
});
