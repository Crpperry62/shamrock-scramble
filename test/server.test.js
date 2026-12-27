import test from 'node:test';
import assert from 'node:assert';
import { handle, memoryStore } from '../supabase/functions/play/handler.js';

async function table(n = 3) {
  const store = memoryStore(), who = [await handle({ do: 'create', name: 'P0' }, store)];
  for (let i = 1; i < n; i++) who.push(await handle({ do: 'join', code: who[0].code, name: 'P' + i }, store));
  const act = (i, type, extra) => handle({ ...extra, do: 'act', type, code: who[i].code, token: who[i].token }, store);
  const view = i => handle({ do: 'view', code: who[i].code, token: who[i].token }, store);
  return { store, who, act, view, raw: store.rooms.get(who[0].code) };
}
const clues = ['zq1', 'zq2', 'zq3', 'zq4'];

test('no view ever contains a token, and guessers never see the answer', async () => {
  const t = await table(); await t.act(0, 'start');
  for (let i = 0; i < 3; i++) await t.act(i, 'clues', { clues });
  for (let i = 0; i < 3; i++) {
    const v = await t.view(i), s = JSON.stringify(v);
    for (const w of t.who) assert.ok(!s.includes(w.token));
    if (v.you !== v.spectatorId) { assert.equal(v.pairs, undefined); assert.equal(v.solution, undefined); }
  }
});
test('others see who has submitted, but not their clues', async () => {
  const t = await table(); await t.act(0, 'start'); await t.act(1, 'clues', { clues });
  const v = await t.view(2);
  assert.deepEqual(v.players.map(p => p.submitted), [false, true, false]);
  assert.ok(!JSON.stringify(v).includes('zq1'));
});
test('simultaneous submissions are all kept', async () => {
  const t = await table(6); await t.act(0, 'start');
  await Promise.all([0, 1, 2, 3, 4, 5].map(i => t.act(i, 'clues', { clues })));
  assert.equal((await t.view(0)).phase, 'guessing');
});
test('bad tokens and unknown rooms are refused', async () => {
  const t = await table();
  await assert.rejects(handle({ do: 'view', code: t.who[0].code, token: 'x' }, t.store), e => e.gone);
  await assert.rejects(handle({ do: 'view', code: t.who[0].code }, t.store), e => e.gone);
  await assert.rejects(handle({ do: 'join', code: 'ZZZZ', name: 'A' }, t.store), /no room/);
});
test('host passes on when they disappear, and they can rejoin by name', async () => {
  const t = await table(), old = (await t.view(1)).hostId;
  t.raw.seen[old] = 0;
  const v = await t.view(1); assert.equal(v.hostId, v.you);
  const back = await handle({ do: 'join', code: t.who[0].code, name: 'p0' }, t.store);
  assert.equal((await handle({ do: 'view', ...back }, t.store)).you, old);
  await assert.rejects(handle({ do: 'join', code: t.who[0].code, name: 'P1' }, t.store), /already has that name/);
});
test('if the last person to agree drops out, the answer still goes in', async () => {
  const t = await table(4); await t.act(0, 'start');
  for (let i = 0; i < 4; i++) await t.act(i, 'clues', { clues });
  const views = await Promise.all([0, 1, 2, 3].map(i => t.view(i)));
  const [a, b, c] = [0, 1, 2, 3].filter(i => views[i].you !== views[i].spectatorId), cards = views[a].round.cards;
  for (let s = 0; s < 4; s++) await t.act(a, 'move', { cardId: cards[s].id, to: s, rot: 0 });
  const layout = (await t.view(a)).round.cards.filter(x => x.slot !== null).map(x => `${x.slot}:${x.id}:${x.rot}`).sort().join(' ');
  await t.act(a, 'agree', { yes: true, layout }); await t.act(b, 'agree', { yes: true, layout });
  assert.equal((await t.view(a)).guesses.length, 0);
  t.raw.seen[views[c].you] = 0;
  const v = await t.view(a); if (v.guesses.length === 0) assert.equal((await t.view(a)).guesses.length, 1);
});
test('joining twice from one device gives one seat, but a different person still needs their own name', async () => {
  const t = await table(1), code = t.who[0].code, key = 'k'.repeat(32), join = k => handle({ do: 'join', code, name: 'Sam', key: k }, t.store);
  const both = await Promise.all([join(key), join(key)]), later = await join(key);
  assert.equal(both[0].token, both[1].token); assert.equal(later.token, both[0].token);
  const v = await t.view(0); assert.equal(v.players.length, 2); assert.ok(!JSON.stringify(v).includes(key));
  for (const k of ['z'.repeat(32), undefined, '']) await assert.rejects(join(k), /already has that name/);
});
