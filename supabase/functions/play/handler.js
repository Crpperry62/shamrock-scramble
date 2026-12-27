// Turns requests into game actions. Storage is passed in, so tests and local play can use memory.
import crypto from 'node:crypto';
import { Room, RuleError } from './game.js';

const LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';     // no vowels, so no accidental words
const AWAY = 75_000;                        // not heard from for this long = away
const LEAVING = 60_000;                     // closing the page leaves 15 s to come back
const newCode = () => Array.from({ length: 4 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join('');
const gone = msg => Object.assign(new RuleError(msg), { gone: true });

const actions = {
  start: (r, p) => r.start(p.id),
  clues: (r, p, d) => r.submitClues(p.id, d.clues),
  edit: (r, p) => r.editClues(p.id),
  move: (r, p, d) => r.move(p.id, d),
  agree: (r, p, d) => r.agree(p.id, d),
  next: (r, p) => r.next(p.id),
  again: (r, p) => r.again(p.id),
  extra: (r, p, d) => r.setExtra(p.id, d.n),
  nudge: (r, p) => r.nudge(p.id),
  leave: (r, p) => r.removePlayer(p.id),
  host: (r, p, d) => {
    if (p.id !== r.hostId || !r.player(d.id)) throw new RuleError('Only the host can do that.');
    r.hostId = d.id;
  },
  kick: (r, p, d) => {
    if (p.id !== r.hostId || d.id === p.id || !r.player(d.id)) throw new RuleError('Only the host can do that.');
    r.removePlayer(d.id);
  },
};

async function loadRoom(store, code, missing) {
  const row = await store.load(code);
  if (!row) throw missing;
  const room = Room.from(row.state), now = Date.now();
  for (const p of room.players) p.connected = now - (row.seen[p.id] || 0) < AWAY;
  return { room, version: row.version };
}
// Read, change, write back only if nobody else wrote first; otherwise start over.
async function change(store, code, missing, fn) {
  for (let i = 0; i < 15; i++) {
    const { room, version } = await loadRoom(store, code, missing);
    const out = fn(room);
    room.trackLast();
    if (await store.save(code, version, room)) {
      await store.notify(room.channel, version + 1);
      return { room, version: version + 1, out };
    }
    await new Promise(r => setTimeout(r, 10 + crypto.randomInt(60)));
  }
  throw new RuleError('The room is busy. Try again.');
}
const auth = (room, token) => {
  const p = token && room.players.find(x => x.token === token);
  if (!p) throw gone("You're no longer in this room.");
  return p;
};
const seat = (room, d) => { const p = room.addPlayer(d.name, d.key, d.seen); p.connected = true; return p; };
const view = (room, id, version) => ({ ...room.view(id), version });

export async function handle(d, store) {
  const code = String(d.code || '').trim().toUpperCase().slice(0, 4);
  const closed = gone('That room has closed.');

  if (d.do === 'create') {
    for (let i = 0; i < 10; i++) {
      const room = new Room(newCode()), p = seat(room, d);
      if (!await store.insert(room.code, room)) continue;
      await store.seen(room.code, p.id, Date.now());
      return { code: room.code, token: p.token, name: p.name };
    }
    throw new RuleError("Couldn't make a room. Try again.");
  }
  if (d.do === 'join') {
    let joined;
    const { out: p } = await change(store, code, new RuleError("There's no room with that code."), r => joined = seat(r, d));
    await store.seen(code, joined.id, Date.now());
    return { code, token: p.token, name: p.name };
  }
  if (d.do === 'view') {
    let { room, version } = await loadRoom(store, code, closed);
    const p = auth(room, d.token), wasAway = !p.connected;
    await store.seen(code, p.id, Date.now());
    p.connected = true;
    if (!room.player(room.hostId).connected) {
      ({ room, version } = await change(store, code, closed, r => {
        const q = auth(r, d.token); q.connected = true;
        if (!r.player(r.hostId).connected) r.passHost();
      }));
    } else if (room.settled || room.straggler !== (room.last ? room.last.id : null)) {   // someone we were waiting for dropped out
      ({ room, version } = await change(store, code, closed, r => {
        auth(r, d.token).connected = true;
        if (r.settled) r.checkAnswer();
      }));
    } else if (wasAway) await store.notify(room.channel, version + 1);
    return view(room, p.id, version);
  }
  if (d.do === 'bye') {
    const { room } = await loadRoom(store, code, closed);
    await store.seen(code, auth(room, d.token).id, Date.now() - LEAVING);
    return { ok: true };
  }
  if (d.do === 'act') {
    if (!Object.hasOwn(actions, d.type)) throw new RuleError('Unknown action.');
    const { room, version, out } = await change(store, code, closed, r => {
      const p = auth(r, d.token); p.connected = true;
      actions[d.type](r, p, d);
      return p;
    });
    return d.type === 'leave' ? { left: true } : view(room, out.id, version);
  }
  throw new RuleError('Unknown request.');
}

// Shared by the Edge Function and the local dev server.
export async function respond(raw, store) {
  try {
    if (raw.length > 10_000) throw new RuleError('That request is too big.');
    const d = JSON.parse(raw);
    return [200, await handle(d && typeof d === 'object' ? d : {}, store)];
  } catch (e) {
    if (e instanceof RuleError) return [400, { error: e.message, gone: e.gone }];
    if (e instanceof SyntaxError) return [400, { error: 'Bad request.' }];
    console.error(e);
    return [500, { error: 'Something went wrong on the server. Try again.' }];
  }
}

export function memoryStore() {
  const rooms = new Map();
  return {
    rooms,
    async load(c) { const r = rooms.get(c); return r && { version: r.version, state: JSON.parse(r.state), seen: { ...r.seen } }; },
    async insert(c, s) { if (rooms.has(c)) return false; rooms.set(c, { version: 1, state: JSON.stringify(s), seen: {} }); return true; },
    async save(c, v, s) { const r = rooms.get(c); if (!r || r.version !== v) return false; r.version++; r.state = JSON.stringify(s); return true; },
    async seen(c, id, at) { const r = rooms.get(c); if (r) r.seen[id] = at; },
    async notify() {},
  };
}
