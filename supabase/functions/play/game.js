// Pure game rules. No networking in here, so every rule can be tested directly.
import crypto from 'node:crypto';
import CARDS from './cards.js';

const MIN_PLAYERS = 3, MAX_PLAYERS = 6;
const NUDGE_AFTER = 30_000, NUDGE_REST = 20_000;   // when nudging unlocks, and the gap between nudges
const PERFECT = 6;            // 4 cards + 2 bonus for a perfect first attempt
const uid = () => crypto.randomBytes(6).toString('hex');
const shuffle = a => {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
class RuleError extends Error {}
const need = (ok, msg) => { if (!ok) throw new RuleError(msg); };

// Slots: 0 top-left, 1 top-right, 2 bottom-right, 3 bottom-left.
// Sides / edges: 0 top, 1 right, 2 bottom, 3 left. rot = clockwise quarter turns.
const wordAt = (card, side) => card.words[(side - card.rot + 4) % 4];
const pairAt = (cards, edge) => [wordAt(cards[edge], edge), wordAt(cards[(edge + 1) % 4], edge)];

// Obvious inflections only. Looser "same family" cases (Baker/Bakery) are for the table to call.
const plain = s => s.normalize('NFKC').toLowerCase().replace(/[\u2019']/g, '');
function inflects(base, other) {
  if (base.length < 3) return false;
  const forms = ['s', 'es', 'ing', 'ed'].map(x => base + x);
  const last = base.slice(-1);
  forms.push(base + last + 'ing', base + last + 'ed');
  if (last === 'e') forms.push(base.slice(0, -1) + 'ing', base + 'd');
  if (last === 'y') forms.push(base.slice(0, -1) + 'ies', base.slice(0, -1) + 'ied');
  return forms.includes(other);
}
function clueProblem(raw, pair) {
  const clue = String(raw == null ? '' : raw).trim();
  if (!clue) return 'Write a clue here.';
  if (/\s/.test(clue)) return 'A clue is one word, with no spaces.';
  if ([...clue].length > 20) return 'Keep it to 20 characters.';
  if (!/[\p{L}\p{N}]/u.test(clue)) return 'Use letters or numbers.';
  for (const w of pair) {
    const a = plain(w), b = plain(clue);
    if (a === b) return `You can't use the keyword "${w}" itself.`;
    if (inflects(a, b) || inflects(b, a)) return `"${clue}" is in the same word family as "${w}".`;
  }
  return null;
}

class Room {
  constructor(code) {
    this.code = code; this.players = []; this.hostId = null; this.phase = 'lobby';
    this.extra = 1;                           // cards mixed in before guessing; more is harder
    this.last = null;                         // the one person everybody is waiting for, if there is one
    this.deck = [];                           // card numbers still to deal, already shuffled
    this.used = [];                           // card numbers these players have had, oldest first
    this.records = []; this.game = null;
    this.channel = 'crosspatch-' + uid();     // Realtime topic, told only to people in the room
  }
  static from(state) { return Object.assign(new Room(state.code), state); }
  player(id) { return this.players.find(p => p.id === id); }

  // key is a private random id from the player's device, so a repeated join finds the seat it already has.
  // seen lists the cards that device has had in other rooms, oldest first.
  addPlayer(rawName, rawKey, seen) {
    const key = typeof rawKey === 'string' && rawKey.length >= 16 ? rawKey.slice(0, 64) : null;
    const name = String(rawName || '').replace(/\s+/g, ' ').trim().slice(0, 16);
    need(name, 'Enter your name.');
    const same = this.players.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (same && key && same.key === key) return same;
    if (same) {               // dropped out and came back on another device
      need(!same.connected, 'Someone in this room already has that name.');
      same.token = crypto.randomBytes(18).toString('hex'); same.key = key;
      return same;
    }
    need(this.phase === 'lobby', 'That game has already started. Ask the host to let you in next game.');
    need(this.players.length < MAX_PLAYERS, `That room is full (${MAX_PLAYERS} players).`);
    const p = { id: uid(), token: crypto.randomBytes(18).toString('hex'), key, name, connected: false };
    this.players.push(p);
    if (Array.isArray(seen)) {
      const more = new Set(seen.slice(-CARDS.length).filter(n => Number.isInteger(n) && CARDS[n]));
      this.used = [...[...more].filter(n => !this.used.includes(n)), ...this.used];
    }
    if (!this.hostId) this.hostId = p.id;
    return p;
  }

  passHost() {
    const next = this.players.find(p => p.connected && p.id !== this.hostId);
    if (next) this.hostId = next.id;
  }

  removePlayer(id) {
    need(this.phase !== 'guessing' && this.phase !== 'result', "Players can't be removed while guessing.");
    this.players = this.players.filter(p => p.id !== id);
    if (this.hostId === id) this.hostId = (this.players.find(p => p.connected) || this.players[0] || {}).id || null;
    if (this.phase === 'writing') {
      delete this.game.boards[id];
      if (this.players.length < MIN_PLAYERS) { this.phase = 'lobby'; this.game = null; } else this.maybeStartGuessing();
    }
  }

  // Purely random, from the cards these players haven't had. When too few are left, the oldest come back.
  shuffleDeck(count) {
    const used = this.used.slice(Math.max(0, count - (CARDS.length - this.used.length)));
    this.used = used; this.deck = shuffle(CARDS.map((_, n) => n).filter(n => !used.includes(n)));
  }
  draw() {
    if (!this.deck.length) this.shuffleDeck(1);
    const n = this.deck.pop(); this.used.push(n);
    return { id: uid(), n, words: CARDS[n], rot: crypto.randomInt(4) };
  }

  start(byId) {
    need(byId === this.hostId, 'Only the host can start.');
    need(this.phase === 'lobby', 'The game has already started.');
    need(this.players.length >= MIN_PLAYERS, `You need at least ${MIN_PLAYERS} players.`);
    // Shuffle once, up front, with enough for the whole game, so nothing can appear twice in it.
    this.shuffleDeck(this.players.length * (4 + this.extra));
    const boards = {};
    for (const p of this.players) {
      // Each card keeps one color on every screen. Dealt at random, so a color never hints at a spot.
      const colors = shuffle([0, 1, 2, 3, 4, 5, 6]);
      boards[p.id] = { cards: [0, 1, 2, 3].map(i => ({ ...this.draw(), color: colors[i] })), spare: colors.slice(4), clues: null, points: null };
    }
    this.game = { boards, order: null, turn: 0, round: null };
    this.phase = 'writing';
  }

  submitClues(id, clues) {
    need(this.phase === 'writing', "It isn't time to write clues.");
    const b = this.game.boards[id];
    need(Array.isArray(clues) && clues.length === 4, 'Write all four clues.');
    clues.forEach((c, e) => { const bad = clueProblem(c, pairAt(b.cards, e)); need(!bad, bad); });
    b.clues = clues.map(c => c.trim());
    this.maybeStartGuessing();
  }
  editClues(id) {
    need(this.phase === 'writing', 'Everyone has submitted, so clues are locked.');
    this.game.boards[id].clues = null;
  }

  maybeStartGuessing() {
    const ids = this.players.map(p => p.id);
    if (!ids.every(id => this.game.boards[id].clues)) return;
    const first = crypto.randomInt(ids.length);       // random first player, then around the table
    this.game.order = [...ids.slice(first), ...ids.slice(0, first)];
    this.game.turn = 0;
    this.beginRound();
  }

  beginRound() {
    const g = this.game, b = g.boards[g.order[g.turn]];
    const cards = shuffle([...b.cards, ...Array.from({ length: this.extra }, (_, i) => ({ ...this.draw(), color: b.spare?.[i] }))])
      .map(c => ({ id: c.id, n: c.n, words: c.words, color: c.color, rot: crypto.randomInt(4), slot: null, locked: false }));
    g.round = { cards, attempt: 1, removed: 0, activity: null, outcome: null, guesses: [], agreed: [] };
    this.phase = 'guessing';
  }

  get spectatorId() { return this.game && this.game.order ? this.game.order[this.game.turn] : null; }
  // Moves the game on from a result: the host, or the next connected guesser on the host's own board.
  get captainId() {
    const s = this.spectatorId, host = this.player(this.hostId);
    if (host && host.connected && host.id !== s) return host.id;
    const at = this.players.findIndex(p => p.id === s), n = this.players.length;
    for (let i = 1; i < n; i++) { const p = this.players[(at + i) % n]; if (p.connected) return p.id; }
    return null;
  }

  setExtra(id, n) {
    need(id === this.hostId, 'Only the host can change that.');
    need(this.phase === 'lobby', 'Change this before the game starts.');
    need([1, 2, 3].includes(n), 'Choose 1, 2 or 3 extra cards.');
    this.extra = n;
  }
  // Tie-break: the player to the left of the spectator has the last word.
  get deciderId() {
    const o = this.game.order;
    return o[(this.game.turn + 1) % o.length];
  }

  move(id, { cardId, to, rot }) {
    need(this.phase === 'guessing', "It isn't time to place cards.");
    need(id !== this.spectatorId, "This is your board, so you can't touch the cards.");
    const r = this.game.round, c = r.cards.find(x => x.id === cardId);
    need(c, 'That card is gone.');
    need(!c.locked, 'That card is already correct.');
    need(to === null || [0, 1, 2, 3].includes(to), 'Bad spot.');
    need([0, 1, 2, 3].includes(rot), 'Bad rotation.');
    const there = to === null ? null : r.cards.find(x => x.slot === to && x !== c);
    if (there) { need(!there.locked, 'That spot is already correct.'); there.slot = c.slot; }
    const verb = c.slot === to ? 'turned' : 'moved';
    c.slot = to; c.rot = rot;
    r.agreed = [];                            // a changed board needs a fresh yes from everyone
    r.activity = `${this.player(id).name} ${verb} a card`;
  }

  // Identifies exactly what is on the board, so nobody agrees to a board they haven't seen.
  layout() {
    return this.game.round.cards.filter(c => c.slot !== null).map(c => `${c.slot}:${c.id}:${c.rot}`).sort().join(' ');
  }
  agree(id, { yes, layout }) {
    need(this.phase === 'guessing', "It isn't time to agree on an answer.");
    need(id !== this.spectatorId, "This is your board, so you can't help decide.");
    const r = this.game.round;
    need(r.cards.filter(c => c.slot !== null).length === 4, 'Place four cards first.');
    need(!yes || layout === this.layout(), 'The board just changed. Take another look.');
    r.agreed = (r.agreed || []).filter(x => x !== id);
    if (yes) r.agreed.push(id);
    if (this.settled) this.checkAnswer();
  }
  // Guessers who still have to agree. People who dropped out don't block.
  get waitingOn() {
    const agreed = this.game.round.agreed || [];
    return this.players.filter(p => p.connected && p.id !== this.spectatorId && !agreed.includes(p.id)).map(p => p.id);
  }
  // True once the last guesser has agreed (or the only one left to agree has dropped out).
  get settled() {
    return this.phase === 'guessing' && (this.game.round.agreed || []).length > 0 && !this.waitingOn.length;
  }

  // The only person still to submit clues or agree, or null.
  get straggler() {
    let left = [];
    if (this.phase === 'writing') left = this.players.filter(p => !this.game.boards[p.id].clues).map(p => p.id);
    if (this.phase === 'guessing' && (this.game.round.agreed || []).length) left = this.waitingOn;
    return left.length === 1 ? left[0] : null;
  }
  trackLast(now = Date.now()) {
    const id = this.straggler;
    if (!id) this.last = null;
    else if (!this.last || this.last.id !== id) this.last = { id, since: now, nudgedAt: null, by: null };
  }
  nudge(id, now = Date.now()) {
    const l = this.last;
    need(l && l.id === this.straggler, 'Nobody needs a nudge right now.');
    need(l.id !== id, "You're the one everyone is waiting for!");
    need(now >= Room.nudgeAt(l), "It's too soon to nudge.");
    l.nudgedAt = now; l.by = this.player(id).name;
  }
  static nudgeAt(l) { return l.nudgedAt ? l.nudgedAt + NUDGE_REST : l.since + NUDGE_AFTER; }

  checkAnswer() {
    const g = this.game, r = g.round, b = g.boards[this.spectatorId];
    const placed = r.cards.filter(c => c.slot !== null);
    const right = placed.filter(c => b.cards[c.slot].id === c.id && b.cards[c.slot].rot === c.rot);
    (r.guesses ||= []).push(placed.map(c => ({ id: c.id, slot: c.slot, rot: c.rot, ok: right.includes(c) })));
    if (r.attempt === 1 && right.length < 4) {
      for (const c of placed) if (right.includes(c)) c.locked = true; else c.slot = null;
      r.attempt = 2; r.removed = 4 - right.length; r.activity = null; r.agreed = [];
      return;
    }
    b.points = r.attempt === 1 ? PERFECT : right.length;
    r.outcome = { points: b.points, attempt: r.attempt, correct: right.map(c => c.slot) };
    this.phase = 'result';
  }

  next(id) {
    need(this.phase === 'result', 'Nothing to move on from.');
    need(id === this.hostId || id === this.captainId, 'Only the host can move on.');
    const g = this.game;
    if (++g.turn < g.order.length) return this.beginRound();
    this.phase = 'final';
    this.records.push({ total: this.total(), max: g.order.length * PERFECT, names: g.order.map(x => this.player(x).name) });
  }
  total() { return Object.values(this.game.boards).reduce((n, b) => n + (b.points || 0), 0); }

  again(id) {
    need(this.phase === 'final', "The game isn't over.");
    need(id === this.hostId, 'Only the host can start again.');
    this.phase = 'lobby'; this.game = null;
  }

  // What one player is allowed to know. Guessers never receive the solution.
  view(id, now = Date.now()) {
    const g = this.game, l = this.last;
    const v = {
      code: this.code, channel: this.channel, phase: this.phase, extra: this.extra, you: id, hostId: this.hostId, min: MIN_PLAYERS, max: MAX_PLAYERS,
      players: this.players.map(p => ({
        id: p.id, name: p.name, connected: p.connected,
        submitted: !!(g && g.boards[p.id] && g.boards[p.id].clues),
        points: g && g.boards[p.id] ? g.boards[p.id].points : null,
      })),
    };
    // Durations rather than clock times, so a device with the wrong time still counts correctly.
    v.last = l && { id: l.id, waited: now - l.since, nudgeIn: Math.max(0, Room.nudgeAt(l) - now), nudge: l.nudgedAt, nudgedAgo: l.nudgedAt && now - l.nudgedAt, by: l.by };
    if (this.phase === 'writing') {
      const b = g.boards[id];
      v.board = { cards: b.cards, clues: b.clues, pairs: [0, 1, 2, 3].map(e => pairAt(b.cards, e)) };
    }
    if (this.phase === 'guessing' || this.phase === 'result') {
      const b = g.boards[this.spectatorId], r = g.round;
      Object.assign(v, {
        spectatorId: this.spectatorId, captainId: this.captainId, deciderId: this.deciderId, turn: g.turn, turns: g.order.length,
        total: this.total(), clues: b.clues, guesses: r.guesses || [],
      });
      if (this.phase === 'guessing') {
        v.round = { cards: r.cards, attempt: r.attempt, removed: r.removed, activity: r.activity, agreed: r.agreed || [] };
        v.waitingOn = this.waitingOn;
        if (id === this.spectatorId) v.pairs = [0, 1, 2, 3].map(e => pairAt(b.cards, e));
      } else { v.outcome = r.outcome; v.solution = b.cards; v.cards = r.cards; v.pairs = [0, 1, 2, 3].map(e => pairAt(b.cards, e)); }
    }
    if (this.phase === 'final') {
      v.total = this.total(); v.best = g.order.length * PERFECT;
      v.order = g.order; v.records = this.records;
    }
    return v;
  }
}
export { Room, RuleError, clueProblem, pairAt, wordAt, MIN_PLAYERS, MAX_PLAYERS };
