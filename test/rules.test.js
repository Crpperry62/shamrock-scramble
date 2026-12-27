import test from 'node:test';
import assert from 'node:assert';
import { Room, clueProblem, pairAt } from '../supabase/functions/play/game.js';
import WORDS from '../supabase/functions/play/words.js';

function setup(n = 3) {
  const r = new Room('TEST');
  for (let i = 0; i < n; i++) r.addPlayer('P' + i).connected = true;
  return r;
}
function toGuessing(n) {
  const r = setup(n); r.start(r.hostId);
  for (const p of r.players) r.submitClues(p.id, ['zq1', 'zq2', 'zq3', 'zq4']);
  return r;
}
const guesser = r => r.players.find(p => p.id !== r.spectatorId).id;
// wrong: slot -> 'spin' puts the right card in the right spot, wrongly turned
function place(r, spin = []) {
  r.game.boards[r.spectatorId].cards.forEach((c, slot) => {
    if (r.game.round.cards.find(x => x.id === c.id).locked) return;
    r.move(guesser(r), { cardId: c.id, to: slot, rot: (c.rot + (spin.includes(slot) ? 1 : 0)) % 4 });
  });
}

test('word list is unique, short, and covers a full table', () => {
  assert.equal(new Set(WORDS.map(w => w.toLowerCase())).size, WORDS.length);
  assert.deepEqual(WORDS.filter(w => w.length > 10), []);
  assert.ok(WORDS.length >= 6 * 5 * 4);
});
test('3 to 6 players', () => {
  const r = setup(2); assert.throws(() => r.start(r.hostId), /at least 3/);
  const f = setup(6); assert.throws(() => f.addPlayer('Late'), /full/);
});
test('no word appears twice in one game, game after game', () => {
  const r = setup(6);
  for (let g = 0; g < 12; g++) {
    r.start(r.hostId);
    for (const p of r.players) r.submitClues(p.id, ['zq1', 'zq2', 'zq3', 'zq4']);
    const seen = [];
    for (let i = 0; i < 6; i++) { seen.push(...r.game.round.cards.flatMap(c => c.words)); place(r); r.submitAnswer(r.captainId); r.next(r.hostId); }
    assert.equal(new Set(seen).size, 120);
    r.again(r.hostId);
  }
});
test('clue rules', () => {
  const pair = ['Princess', 'Baby'];
  for (const ok of ['Rabbit', 'FBI', '13', 'Bzzzz', 'Jean-Luc', 'Élan']) assert.equal(clueProblem(ok, pair), null, ok);
  for (const bad of ['', 'two words', 'princess', 'BABY', 'babies', '!!!', 'x'.repeat(21)]) assert.ok(clueProblem(bad, pair), bad);
});
test('pairs read clockwise round the board', () => {
  const c = n => ({ words: ['t', 'r', 'b', 'l'].map(s => s + n), rot: 0 });
  const cards = [c(0), c(1), c(2), c(3)];
  assert.deepEqual([0, 1, 2, 3].map(e => pairAt(cards, e)), [['t0', 't1'], ['r1', 'r2'], ['b2', 'b3'], ['l3', 'l0']]);
  cards[0].rot = 1; assert.equal(pairAt(cards, 0)[0], 'l0');
});
test('perfect first attempt scores 6', () => {
  const r = toGuessing(); assert.equal(r.game.round.cards.length, 5);
  place(r); r.submitAnswer(r.captainId);
  assert.equal(r.phase, 'result'); assert.equal(r.game.round.outcome.points, 6);
});
test('right spot but wrong rotation is removed; right cards lock; second try scores 1 per card', () => {
  const r = toGuessing(); place(r, [0, 2]); r.submitAnswer(r.captainId);
  assert.equal(r.phase, 'guessing'); assert.equal(r.game.round.attempt, 2); assert.equal(r.game.round.removed, 2);
  const locked = r.game.round.cards.filter(c => c.locked);
  assert.deepEqual(locked.map(c => c.slot).sort(), [1, 3]);
  assert.throws(() => r.move(guesser(r), { cardId: locked[0].id, to: null, rot: 0 }), /already correct/);
  assert.throws(() => r.submitAnswer(r.captainId), /four cards/);
  place(r, [2]); r.submitAnswer(r.captainId);
  assert.equal(r.phase, 'result'); assert.equal(r.game.round.outcome.points, 3);
});
test('all right on the second attempt scores 4, with no bonus', () => {
  const r = toGuessing(); place(r, [0]); r.submitAnswer(r.captainId); place(r); r.submitAnswer(r.captainId);
  assert.equal(r.game.round.outcome.points, 4);
});
test('spectator is hands-off, and the solution stays on the server', () => {
  const r = toGuessing();
  assert.throws(() => r.move(r.spectatorId, { cardId: r.game.round.cards[0].id, to: 0, rot: 0 }), /your board/);
  assert.throws(() => r.submitAnswer(r.spectatorId), /Only the host/);
  const v = r.view(guesser(r)); assert.equal(v.solution, undefined); assert.equal(v.pairs, undefined);
});
test('host submits, except on their own board', () => {
  const r = toGuessing();
  for (let i = 0; i < 3; i++) {
    if (r.spectatorId === r.hostId) assert.notEqual(r.captainId, r.hostId); else assert.equal(r.captainId, r.hostId);
    place(r); r.submitAnswer(r.captainId); r.next(r.hostId);
  }
  assert.equal(r.phase, 'final'); assert.equal(r.total(), 18); assert.equal(r.records[0].max, 18);
});
test('placing on an occupied spot swaps', () => {
  const r = toGuessing(), [a, b] = r.game.round.cards, g = guesser(r);
  r.move(g, { cardId: a.id, to: 0, rot: 0 }); r.move(g, { cardId: b.id, to: 1, rot: 0 }); r.move(g, { cardId: a.id, to: 1, rot: 0 });
  assert.equal(a.slot, 1); assert.equal(b.slot, 0);
});
test('harder mode mixes in 2 or 3 extra cards for everyone, still with unique words', () => {
  const r = setup(6); r.setExtra(r.hostId, 3); r.start(r.hostId);
  assert.throws(() => r.setExtra(r.hostId, 1), /before the game/);
  for (const p of r.players) r.submitClues(p.id, ['zq1', 'zq2', 'zq3', 'zq4']);
  const seen = [];
  for (let i = 0; i < 6; i++) { assert.equal(r.game.round.cards.length, 7); seen.push(...r.game.round.cards.flatMap(c => c.words)); place(r); r.submitAnswer(r.captainId); r.next(r.hostId); }
  assert.equal(new Set(seen).size, 168);
});
test('the player to the left of the spectator breaks ties', () => {
  const r = toGuessing(4), i = r.players.findIndex(p => p.id === r.spectatorId);
  assert.equal(r.deciderId, r.players[(i + 1) % 4].id);
});
test('every guess and every card is kept for the talk afterwards', () => {
  const r = toGuessing(); place(r, [0]); r.submitAnswer(r.captainId);
  assert.equal(r.view(guesser(r)).solution, undefined);
  assert.deepEqual(r.view(guesser(r)).guesses[0].map(c => [c.slot, c.ok]).sort(), [[0, false], [1, true], [2, true], [3, true]]);
  place(r, [0]); r.submitAnswer(r.captainId);
  const v = r.view(guesser(r));
  assert.equal(v.guesses.length, 2); assert.equal(v.cards.length, 5); assert.equal(v.pairs.length, 4);
  assert.throws(() => r.move(guesser(r), { cardId: v.cards[0].id, to: 0, rot: 0 }), /isn't time/);
});
