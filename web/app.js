'use strict';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const app = $('#app');
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const COLORS = ['var(--gold)', 'var(--coral)', 'var(--mint)', 'var(--sky)', 'var(--lilac)', 'var(--lime)', 'var(--sand)'];
const colorOf = (card, i) => COLORS[card.color ?? i];
const TURN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20 3v5h-5"/></svg>';
const mod4 = n => ((n % 4) + 4) % 4;

let me = null, st = null, screen = '';
let boardTurn = 0;            // how this viewer has the board turned, in clockwise quarters (unbounded)
let selected = null, drag = null, lastKey = '';

/* ---------- saved session ---------- */
// sessionStorage keeps tabs separate; localStorage lets someone return after closing the tab.
const store = {
  get(k, s = localStorage) { try { return JSON.parse(s.getItem(k)); } catch { return null; } },
  set(k, v, s = localStorage) { try { v === null ? s.removeItem(k) : s.setItem(k, JSON.stringify(v)); } catch {} },
};
// Private to this device. Lets the game see that a repeated join is the same person.
const deviceKey = store.get('xp-device') || [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
store.set('xp-device', deviceKey);
// Cards this device has had, oldest first, so a new room can deal different ones.
function noteCards() {
  const now = [...(st.board ? st.board.cards : []), ...(st.round ? st.round.cards : [])].map(c => c.n).filter(Number.isInteger);
  if (!now.length) return;
  const old = store.get('xp-cards') || [], fresh = now.filter(n => !old.includes(n));
  if (fresh.length) store.set('xp-cards', [...old, ...fresh].slice(-150));
}
function remember(v) { me = v; store.set('xp', v, sessionStorage); store.set('xp', v); }

/* ---------- network ---------- */
// Every change goes through the Edge Function, which answers with this player's view.
// Realtime only carries "something changed" nudges, so nothing secret is ever broadcast.
const cfg = window.CROSSPATCH || {};
const ready = cfg.dev || (cfg.url && cfg.key);
async function post(body) {
  let r;
  try {
    r = await fetch(`${cfg.url}/functions/v1/play`, { method: 'POST', keepalive: body.do === 'bye',
      headers: { 'Content-Type': 'application/json', apikey: cfg.key }, body: JSON.stringify(body) });
  } catch { throw new Error("Can't reach the game. Check your connection."); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Try again.'), { gone: d.gone });
  return d;
}
const creds = () => ({ code: me.code, token: me.token });
let queue = Promise.resolve(), pending = 0, loading = false, again = false, lastLoad = 0;
function apply(v, mine) {
  if (!me || v.code !== me.code || (st && v.version < st.version)) return;
  if (pending && !mine) return;               // our own newer move is still on its way
  const before = st;
  st = v; st.at = Date.now(); listen(); render(); feelNudge(); noticeSubmits(before); noteCards();
}
// Actions run one at a time, in order, so quick turns can't overtake each other.
function act(type, extra) {
  const who = me; pending++;
  const run = async () => {
    try {
      const v = await post({ ...extra, type, do: 'act', ...creds() });
      pending--;
      if (v.left) return leaveRoom();
      if (!pending) apply(v, true);
    } catch (e) {
      pending--;
      if (me !== who) return;
      toast(e.message);
      if (e.gone) leaveRoom(); else { if (st) st.version = -1; load(); }
    }
  };
  return queue = queue.then(() => { if (me === who) return run(); pending--; });
}
async function load() {
  if (!me) return;
  if (loading) { again = true; return; }
  loading = true; again = false; lastLoad = Date.now();
  const who = me;
  try { const v = await post({ do: 'view', ...creds() }); if (me === who) apply(v); }
  catch (e) { if (me === who) { toast(e.message); if (e.gone) leaveRoom(); } }
  loading = false;
  if (again) load();
}
let sb = null, channel = null, live = false;
function listen() {
  if (channel || cfg.dev || !window.supabase) return;
  sb = sb || window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: false } });
  channel = sb.channel(st.channel);
  channel.on('broadcast', { event: 'changed' }, m => { if (!st || !m.payload || m.payload.version > st.version) load(); })
    .subscribe(s => { const was = live; live = s === 'SUBSCRIBED'; if (live && !was) load(); });
}
function leaveRoom() {
  if (channel) { sb.removeChannel(channel); channel = null; live = false; }
  remember(null); st = null; pending = 0; history.replaceState(null, '', '/'); home();
}
function connect() { st = null; load(); }
// A slow heartbeat shows who's still here. If Realtime is unavailable, poll faster instead.
setInterval(() => { if (me && !document.hidden && Date.now() - lastLoad > (cfg.dev ? 600 : live ? 20_000 : 2500)) load(); }, 500);
setInterval(() => { if (me && document.hidden && Date.now() - lastLoad > 20_000) load(); }, 20_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
addEventListener('pagehide', () => { if (me && ready) post({ do: 'bye', ...creds() }).catch(() => {}); });

// A small note in the corner when someone else hands in their clues.
function noticeSubmits(before) {
  if (!before || before.code !== st.code || before.phase !== 'writing') return;
  for (const p of st.players) {
    const was = before.players.find(x => x.id === p.id);
    if (p.id === st.you || !p.submitted || !was || was.submitted) continue;
    const el = document.createElement('div');
    el.textContent = `✓ ${p.name} submitted`;
    $('#notices').append(el); setTimeout(() => el.remove(), 3000);
  }
}
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

/* ---------- shared pieces ---------- */
const player = id => st.players.find(p => p.id === id) || { name: 'Someone' };
const nameOf = id => id === st.you ? 'you' : player(id).name;
const isHost = () => st.you === st.hostId;

function cardEl(card, color) {
  const el = document.createElement('div');
  el.className = 'card'; el.dataset.id = card.id; el.style.setProperty('--col', color);
  el.innerHTML = card.words.map(w => `<span><b>${esc(w)}</b></span>`).join('');
  return el;
}
// Turn by the shortest way round, so 3 -> 0 doesn't spin backwards.
function setQuarter(el, q) {
  const cur = el._q === undefined ? q : el._q;
  el._q = cur + mod4(q - cur + 1) - 1;
  el.style.transform = `rotate(${el._q * 90}deg)`;
}
function quiltHTML(clues) {
  const edges = [0, 1, 2, 3].map(e => {
    const c = clues && clues[e];
    return `<div class="edge" style="transform:rotate(${e * 90}deg)"><button class="ribbon ${c ? (c.length > 11 ? 'long' : '') : 'none'}" data-edge="${e}" title="Turn this side to the top">${c ? esc(c) : 'clue ' + (e + 1)}</button></div>`;
  }).join('');
  return `<div><div class="quilt"><div class="base"></div>${edges}<div class="slots">${[0, 1, 2, 3].map(s => `<div class="slot" data-slot="${s}"></div>`).join('')}</div></div>
    <div class="turnbtns"><button data-turn="-1">↺ Turn board</button><button data-turn="1">Turn board ↻</button></div></div>`;
}
function turnBoard(q) {
  boardTurn = q;
  $$('.quilt').forEach(b => b.style.transform = `rotate(${q * 90}deg)`);
  $$('.ribbon').forEach(r => r.classList.toggle('on', mod4(+r.dataset.edge + q) === 0));
  upright();
}
// Nothing is ever shown upside down: anything that lands at the bottom of a card or board flips in place.
function upright() {
  for (const el of $$('.card', app)) {
    const q = (el._q || 0) + (el.closest('.slot') ? boardTurn : 0);
    $$('span', el).forEach((w, n) => w.classList.toggle('flip', mod4(q + n) === 2));
    const m = $('.mark', el); if (m) m.style.setProperty('--un', `${-q * 90}deg`);
  }
  $$('.ribbon').forEach(r => r.classList.toggle('flip', mod4(+r.dataset.edge + boardTurn) === 2));
}
const edgeToTop = e => turnBoard(boardTurn + mod4(-e - boardTurn + 1) - 1);
function peopleHTML(status, tools) {
  return st.players.map(p => `<li class="${p.connected ? '' : 'away'}"><span class="nm">${esc(p.name)}${p.id === st.you ? ' (you)' : ''}</span>
    <span class="st ${p.submitted && st.phase === 'writing' ? 'done' : ''}">${status(p)}</span>
    ${tools && isHost() && p.id !== st.you ? `<button data-host="${p.id}">Make host</button><button data-kick="${p.id}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ''}</li>`).join('');
}
function confetti() {
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return;
  for (let i = 0; i < 70; i++) {
    const b = document.createElement('i'); b.className = 'bit';
    b.style.cssText = `left:${Math.random() * 100}vw;background:${COLORS[i % COLORS.length]};animation-delay:${Math.random() * .7}s;--x:${Math.random() * 200 - 100}px;--t:${Math.random() * 1400 - 700}deg`;
    document.body.append(b); setTimeout(() => b.remove(), 3500);
  }
}

/* ---------- screens ---------- */
function render() {
  const key = [st.phase, st.turn, st.round && st.round.attempt, st.phase === 'writing' && !!st.board.clues].join('|');
  const fresh = key !== lastKey;
  const newBoard = st.phase !== screen.split('|')[0] || st.turn !== +screen.split('|')[1];
  lastKey = key;
  if (fresh) { if (newBoard) boardTurn = 0; screen = `${st.phase}|${st.turn}`; selected = null; cancelDrag(); }
  $('#where').textContent = `Room ${st.code}`;
  history.replaceState(null, '', '/?room=' + st.code);
  ({ lobby, writing, guessing, result, final })[st.phase](fresh);
  nudgeBox();
  if (fresh && newBoard) scrollTo(0, 0);
}

/* ---------- waiting on one person ---------- */
function nudgeBox() {
  const box = st && $('.nudge', app); if (!box) return;
  const l = st.last;
  if (!l) { if (box._for) { box.innerHTML = ''; box._for = null; } return; }
  const mine = l.id === st.you, name = player(l.id).name, gap = Date.now() - st.at;
  if (box._for !== l.id) {
    box._for = l.id;
    box.innerHTML = `<div class="note row"><span>${mine ? "Everyone's waiting for you" : `Waiting for ${esc(name)}`}</span><b class="clock"></b>${mine ? '' : '<button class="main"></button>'}</div>`;
    if (!mine) $('button', box).onclick = () => { st.last.nudgeIn = 20_000 + Date.now() - st.at; nudgeBox(); act('nudge'); };
  }
  const secs = Math.floor((l.waited + gap) / 1000), wait = Math.ceil((l.nudgeIn - gap) / 1000), b = $('button', box);
  $('.clock', box).textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  if (b) { b.disabled = wait > 0; b.textContent = wait > 0 ? `Nudge in ${wait}s` : `Nudge ${name}`; }
}
setInterval(nudgeBox, 500);
let felt = null;
function feelNudge() {
  const l = st && st.last;
  if (!l || l.id !== st.you || !l.nudge || l.nudge === felt || l.nudgedAgo > 30_000) return;
  felt = l.nudge;
  toast(`👋 ${l.by} nudged you!`);
  app.classList.remove('shake'); void app.offsetWidth; app.classList.add('shake');
  if (navigator.vibrate) navigator.vibrate([90, 60, 90]);
  if (document.hidden) document.title = "👋 It's your turn!";
  try {                                       // two soft notes; some browsers may block sound
    const a = new (window.AudioContext || window.webkitAudioContext)();
    [523, 784].forEach((f, i) => {
      const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + i * .16;
      o.frequency.value = f; g.gain.setValueAtTime(.0001, t); g.gain.exponentialRampToValueAtTime(.12, t + .02); g.gain.exponentialRampToValueAtTime(.0001, t + .3);
      o.connect(g).connect(a.destination); o.start(t); o.stop(t + .32);
    });
    setTimeout(() => a.close(), 900);
  } catch {}
}
const pageTitle = document.title;
document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = pageTitle; });

function home() {
  if (!ready) { app.innerHTML = '<div class="stack"><h1>Almost there</h1><p>Add your Supabase project URL and publishable key to <b>config.js</b>, then reload.</p></div>'; return; }
  lastKey = ''; screen = ''; $('#where').textContent = '';
  const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase().slice(0, 4);
  const old = store.get('xp');
  app.innerHTML = `<div class="home"><div class="stack"><img class="art" src="/icon.svg" alt="">
      <h1>Four patches, four clues, one team.</h1>
      <p class="lead">Write one-word clues that tie your cards together, then see if your friends can stitch them back in place.</p></div>
    <form class="stack">
      ${old && (!code || old.code === code) ? `<button type="button" class="main" id="back">Rejoin ${esc(old.code)} as ${esc(old.name)}</button><div class="or">or</div>` : ''}
      <label>Your name<input id="name" maxlength="16" autocomplete="nickname" value="${esc(old ? old.name : '')}"></label>
      <label for="code">Room code</label>
      <div class="join"><input id="code" class="code-in" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="4 letters" value="${esc(code)}"><button class="main">Join room</button></div>
      <div class="or">or</div>
      <button type="button" id="create">Start a new room</button>
      <p class="soft">3 to 6 players. No account needed.</p>
    </form></div>`;
  let busy = false;             // one tap is enough: stay locked until the room opens or joining fails
  const lock = on => { busy = on; $$('.home button').forEach(b => b.disabled = on); };
  const enter = async (kind) => {
    if (busy) return;
    const name = $('#name').value.trim(), room = $('#code').value.trim();
    if (!name) { toast('Enter your name first.'); return $('#name').focus(); }
    if (kind === 'join' && !room) { toast('Enter the room code.'); return $('#code').focus(); }
    lock(true);
    try { remember(await post({ do: kind, name, code: room, key: deviceKey, seen: store.get('xp-cards') || [] })); connect(); } catch (e) { lock(false); toast(e.message); }
  };
  $('form', app).onsubmit = e => { e.preventDefault(); enter('join'); };
  $('#create').onclick = () => enter('create');
  if ($('#back')) $('#back').onclick = () => { if (busy) return; lock(true); remember(old); connect(); };
}

function lobby() {
  const short = st.min - st.players.length;
  app.innerHTML = `<div class="lobby"><div class="stack"><h2>Room code</h2><div class="bigcode">${esc(st.code)}</div>
      <p class="soft">Friends open <b>${esc(location.host)}</b> and type the code, or use your link.</p>
      <div class="row"><button id="copy">Copy invite link</button><button class="quiet" id="leave">Leave room</button></div></div>
    <div class="stack"><h2>Players, ${st.players.length} of ${st.max}</h2>
      <ul class="people">${peopleHTML(p => p.id === st.hostId ? 'Host' : p.connected ? '' : 'Away', true)}${'<li class="empty soft">Open seat</li>'.repeat(st.max - st.players.length)}</ul>
      <div class="row" role="group" aria-label="Extra cards per quilt"><span>Extra cards</span>${[1, 2, 3].map(n => `<button data-extra="${n}" aria-pressed="${st.extra === n}" ${isHost() ? '' : 'disabled'}>${n}</button>`).join('')}<span class="soft">${['Standard', 'Harder', 'Hardest'][st.extra - 1]}</span></div>
      ${isHost() ? `<button class="main" id="start" ${short > 0 ? 'disabled' : ''}>${short > 0 ? `Waiting for ${short} more` : 'Start game'}</button>`
        : `<p class="note">Waiting for ${esc(nameOf(st.hostId))} to start the game.</p>`}</div></div>`;
  $('#copy').onclick = async () => {
    const link = `${location.origin}/?room=${st.code}`;
    try { await navigator.clipboard.writeText(link); toast('Invite link copied.'); } catch { prompt('Copy this link:', link); }
  };
  $('#leave').onclick = () => act('leave');
  $$('[data-extra]').forEach(b => b.onclick = () => act('extra', { n: +b.dataset.extra }));
  if ($('#start')) $('#start').onclick = () => act('start');
}

function drafts(v) {
  const k = `xp-draft-${st.code}-${st.board.cards[0].id}`;
  if (v) store.set(k, v, sessionStorage);
  return store.get(k, sessionStorage) || ['', '', '', ''];
}
function writing(fresh) {
  const done = !!st.board.clues;
  if (fresh) {
    const clues = st.board.clues || drafts();
    app.innerHTML = `<div class="play"><div class="head"><h1>${done ? 'Clues in. Waiting for the others.' : 'Write a clue for each side'}</h1>
        <p class="soft">${done ? 'You can still change them until the last player submits.' : "One word that links the two keywords on that side. The cards can't be moved."}</p></div>
      ${quiltHTML(clues)}
      <div class="stack">${done ? '<button id="edit">Change my clues</button>' : `<form class="clues" novalidate>${st.board.pairs.map((p, e) =>
        `<label><span>${esc(p[0])} + ${esc(p[1])}</span><input data-e="${e}" maxlength="20" autocomplete="off" autocapitalize="words" spellcheck="true" value="${esc(clues[e])}" enterkeyhint="${e < 3 ? 'next' : 'done'}"><span class="err"></span></label>`).join('')}
        <button class="main">Submit clues</button></form>`}
        <h2>Who's ready</h2><ul class="people" id="ready"></ul><div class="nudge"></div></div></div>`;
    st.board.cards.forEach((c, i) => { const el = cardEl(c, colorOf(c, i)); setQuarter(el, c.rot); $(`[data-slot="${i}"]`).append(el); });
    turnBoard(boardTurn);
    if (done) $('#edit').onclick = () => act('edit');
    else {
      const inputs = $$('.clues input');
      const errs = i => { const v = i.value.trim(); return /\s/.test(v) ? 'A clue is one word, with no spaces.' : ''; };
      const showErr = (i, m) => { i.classList.toggle('bad', !!m); i.nextElementSibling.textContent = m; };
      inputs.forEach((i, n) => {
        i.onfocus = () => edgeToTop(n);
        i.oninput = () => {
          drafts(inputs.map(x => x.value));
          const r = $(`[data-edge="${n}"]`), v = i.value.trim();
          r.textContent = v || 'clue ' + (n + 1); r.classList.toggle('none', !v); r.classList.toggle('long', v.length > 11);
          showErr(i, errs(i));
        };
        i.onkeydown = e => { if (e.key === 'Enter' && n < 3) { e.preventDefault(); inputs[n + 1].focus(); } };
      });
      $('.clues').onsubmit = e => {
        e.preventDefault();
        inputs.forEach(i => showErr(i, i.value.trim() ? errs(i) : 'Write a clue here.'));
        const bad = inputs.find(i => i.classList.contains('bad'));
        if (bad) return bad.focus();
        act('clues', { clues: inputs.map(i => i.value.trim()) });
      };
    }
  }
  $('#ready').innerHTML = peopleHTML(p => p.submitted ? '✓ Submitted' : p.connected ? 'Writing…' : 'Away', true);
}

function guessing(fresh) {
  const watching = st.you === st.spectatorId, who = player(st.spectatorId).name, r = st.round;
  if (fresh) {
    app.innerHTML = `<div class="play"><div class="head"><h1>${watching ? 'Your friends are rebuilding your quilt' : `Rebuild ${esc(who)}'s quilt`}</h1>
        <p class="soft">Quilt ${st.turn + 1} of ${st.turns}. Team score ${st.total}.</p></div>
      ${quiltHTML(st.clues)}
      <div class="stack">
        ${r.attempt === 2 ? `<p class="note warn">Not quite. ${r.removed} ${r.removed === 1 ? 'card was' : 'cards were'} wrong and came off. This is the last try, for 1 point per correct card.</p>` : ''}
        ${watching ? `<p class="note">Watch, but don't talk or react. They have to work it out from your clues.</p>` : `<p class="soft">Drag a card onto the board, or tap a card and then a spot. Tap its arrow to turn it. ${st.extra === 1 ? "One card doesn't" : `${st.extra} cards don't`} belong. If you can't agree, ${st.deciderId === st.you ? 'you decide' : `${esc(player(st.deciderId).name)} decides`}.</p>`}
        <div class="tray" data-tray></div><p class="act" aria-live="polite"></p>
        ${watching ? `<h2>What you wrote</h2><ul class="pairs">${st.pairs.map((p, e) => `<li><span>${esc(p[0])} + ${esc(p[1])}</span><b>${esc(st.clues[e])}</b></li>`).join('')}</ul>` : ''}
        <div id="submit" class="stack"></div><div class="nudge"></div>
        ${st.guesses.length ? `<details class="mini"><summary>Look at your first guess</summary>${quiltHTML(st.clues)}</details>` : ''}</div></div>`;
    if (st.guesses.length) fillBoard($('.mini'), st.guesses[0], r.cards);
    turnBoard(boardTurn);
  }
  // Keep each card's element between updates so turns animate and focus survives.
  const els = new Map($$('.card[data-id]', app).map(e => [e.dataset.id, e]));
  if (selected && !r.cards.some(c => c.id === selected && !c.locked)) selected = null;
  const focus = document.activeElement;
  r.cards.forEach((c, i) => {
    let el = els.get(c.id);
    if (!el) {
      el = cardEl(c, colorOf(c, i));
      if (!watching && !c.locked) {
        el.classList.add('live'); el.tabIndex = 0; el.setAttribute('role', 'button');
        el.setAttribute('aria-label', `Card: ${c.words.join(', ')}. Enter to pick up, R to turn.`);
        el.insertAdjacentHTML('beforeend', `<button class="turn" tabindex="-1" aria-label="Turn card">${TURN_ICON}</button>`);
      }
      if (c.locked) el.insertAdjacentHTML('beforeend', '<div class="mark">✓</div>');
    }
    const home = c.slot === null ? $('.tray') : $(`[data-slot="${c.slot}"]`);
    if (el.parentNode !== home) { home.append(el); el._q = undefined; }
    setQuarter(el, c.rot);
    el.classList.toggle('sel', c.id === selected);
    el.classList.toggle('src', !!drag && drag.on && drag.id === c.id);
  });
  upright();
  if (focus && focus.classList && focus.classList.contains('card') && focus.isConnected) focus.focus({ preventScroll: true });
  const tray = $('.tray'), loose = r.cards.filter(c => c.slot === null);
  const hint = $('.hint', tray); if (hint) hint.remove();
  if (!loose.length) tray.insertAdjacentHTML('beforeend', '<p class="hint">All cards are on the board.</p>');
  $$('.slot').filter(s => !s.closest('.mini')).forEach(s => s.classList.toggle('can', !!selected && !r.cards.some(c => c.locked && c.slot === +s.dataset.slot)));
  $('.act').textContent = r.activity || '';
  const placed = r.cards.length - loose.length, box = $('#submit');
  const need = 4 - placed, agreed = r.agreed.includes(st.you);
  const html = `${watching ? '' : `<button class="${agreed ? '' : 'main'}" id="agree" aria-pressed="${agreed}" ${need > 0 ? 'disabled' : ''}>${need > 0 ? `Place ${need} more before you agree` : agreed ? 'You agreed. Tap to take it back.' : 'I agree with this board'}</button>
    <p class="soft">${r.attempt === 1 ? 'It submits' : 'Your final answer submits'} as soon as everyone agrees. Moving a card resets this.</p>`}
    <ul class="people small">${st.players.filter(p => p.id !== st.spectatorId).map(p => `<li class="${p.connected ? '' : 'away'}"><span class="nm">${esc(p.name)}${p.id === st.you ? ' (you)' : ''}</span><span class="st ${r.agreed.includes(p.id) ? 'done' : ''}">${r.agreed.includes(p.id) ? '✓ Agrees' : p.connected ? 'Not yet' : 'Away'}</span></li>`).join('')}</ul>`;
  if (box._html !== html) {
    box.innerHTML = box._html = html;
    if ($('#agree')) $('#agree').onclick = () => act('agree', { yes: !st.round.agreed.includes(st.you), layout: layout() });
  }
}

// Fill a read-only board. Nothing on it can be dragged or turned.
function fillBoard(root, placed, words) {
  for (const c of placed) {
    const i = words.findIndex(w => w.id === c.id), el = cardEl(words[i], colorOf(words[i], i));
    delete el.dataset.id; setQuarter(el, c.rot);
    if (c.missed) el.classList.add('missed');
    if (c.ok !== undefined) el.insertAdjacentHTML('beforeend', `<div class="mark ${c.ok ? '' : 'no'}" role="img" aria-label="${c.ok ? 'Right' : 'Wrong'}">${c.ok ? '✓' : '✕'}</div>`);
    $(`[data-slot="${c.slot}"]`, root).append(el);
  }
}
let shown = 0, revealed = false;       // which guess is on the board (or 'answer'); personal to each viewer
function result(fresh) {
  if (!fresh && $('#nextBox')) return nextBox();
  const o = st.outcome, all = o.points >= 4;
  shown = Math.max(0, st.guesses.length - 1); revealed = false;
  const title = o.points === 6 ? 'Congratulations! Perfect on the first try.' : all ? 'Congratulations! You got it on the second try.' : o.points ? 'Some of it held together.' : 'It came apart this time.';
  const detail = o.points === 6 ? '4 cards plus a 2-point bonus.' : all ? 'All 4 cards correct.' : `${o.points} of 4 cards correct.`;
  app.innerHTML = `<div class="play"><div class="head"><h1>${title}</h1><p class="soft">${detail} Team score ${st.total} after ${st.turn + 1} of ${st.turns} quilts.</p></div>
    <div id="shownBoard"></div>
    <div class="stack"><div class="points">+${o.points}</div><div id="views" class="stack"></div><div id="nextBox"></div></div></div>`;
  showResult(); nextBox();
  if (all) confetti();
}
function showResult() {
  const all = st.outcome.points >= 4, answer = shown === 'answer', last = st.guesses.length - 1;
  const right = new Set((st.guesses[last] || []).filter(c => c.ok).map(c => c.id));
  const placed = answer ? st.solution.map((c, slot) => ({ id: c.id, rot: c.rot, slot, ok: right.has(c.id) || undefined, missed: !right.has(c.id) })) : st.guesses[shown] || [];
  const names = st.guesses.map((g, i) => all && i === last ? 'Winning answer' : i === 0 ? 'First guess' : 'Second guess');
  const board = $('#shownBoard'), views = $('#views');
  board.innerHTML = `<h2 class="cap">${answer ? 'Correct answer' : names[shown] || ''}</h2>${quiltHTML(st.clues)}`;
  fillBoard(board, placed, st.cards);
  const left = st.cards.filter(c => !placed.some(p => p.id === c.id)), known = answer || (all && shown === last);
  views.innerHTML = `${names.length > 1 || revealed ? `<div class="row" role="group" aria-label="Choose what to look at">${names.map((n, i) => `<button data-show="${i}" aria-pressed="${shown === i}">${n}</button>`).join('')}${revealed ? `<button data-show="answer" aria-pressed="${answer}">Correct answer</button>` : ''}</div>` : ''}
    ${!all && !revealed ? `<p class="soft">Talk it over first if you like. This only shows the answer on your screen.</p><button class="main" data-show="answer">Show correct answer</button>` : ''}
    ${answer ? `<p class="note">The outlined cards are the ones you missed.</p>` : ''}
    <h3>${known ? (left.length === 1 ? "The extra card that didn't belong" : "The extra cards that didn't belong") : 'Not on the board'}</h3><div class="tray"></div>
    ${known ? `<h3>The pairs</h3><ul class="pairs">${st.pairs.map((p, e) => `<li><span>${esc(p[0])} + ${esc(p[1])}</span><b>${esc(st.clues[e])}</b></li>`).join('')}</ul>` : ''}`;
  left.forEach(c => { const el = cardEl(c, colorOf(c, st.cards.indexOf(c))); delete el.dataset.id; setQuarter(el, c.rot); $('.tray', views).append(el); });
  $$('[data-show]', views).forEach(b => b.onclick = () => {
    shown = b.dataset.show === 'answer' ? 'answer' : +b.dataset.show;
    if (shown === 'answer') revealed = true;
    showResult();
  });
  turnBoard(boardTurn);
}
function nextBox() {
  const last = st.turn + 1 === st.turns;
  $('#nextBox').innerHTML = isHost() || st.you === st.captainId ? `<button class="main" id="next">${last ? 'See final score' : 'Next quilt'}</button>`
    : `<p class="soft">Waiting for ${esc(nameOf(st.hostId))} to continue.</p>`;
  if ($('#next')) $('#next').onclick = () => act('next');
}

function final(fresh) {
  const share = st.total / st.best;
  const line = share === 1 ? 'Flawless. Not a stitch out of place.' : share >= .8 ? 'Beautiful work. You all think alike.' : share >= .55 ? 'A good sturdy quilt.' : share >= .3 ? 'A few loose threads.' : 'It has holes, but it has charm.';
  const top = Math.max(...st.records.map(r => r.total / r.max));
  app.innerHTML = `<div class="lobby"><div class="stack"><h1>${line}</h1><div class="points">${st.total}<span class="soft" style="font-size:.35em;letter-spacing:0"> of ${st.best}</span></div>
      <div class="row">${isHost() ? '<button class="main" id="again">Play again</button>' : `<p class="note">Waiting for ${esc(nameOf(st.hostId))} to start another game.</p>`}<button class="quiet" id="leave">Leave room</button></div></div>
    <div class="stack"><h2>Quilt by quilt</h2><table class="scores">${st.order.map(id => `<tr><td>${esc(player(id).name)}'s quilt</td><td>${st.players.some(p => p.id === id) ? player(id).points : ''} of 6</td></tr>`).join('')}</table>
      ${st.records.length > 1 ? `<h2>This room's games</h2><table class="scores">${st.records.map((r, i) => `<tr><td>Game ${i + 1}: ${esc(r.names.join(', '))}${r.total / r.max === top ? ' (best)' : ''}</td><td>${r.total} of ${r.max}</td></tr>`).join('')}</table>` : ''}</div></div>`;
  $('#leave').onclick = () => act('leave');
  if ($('#again')) $('#again').onclick = () => act('again');
  if (fresh && share >= .55) confetti();
}

/* ---------- moving cards ---------- */
const canPlay = () => st && st.phase === 'guessing' && st.you !== st.spectatorId;
// Must match layout() on the server.
const layout = () => st.round.cards.filter(c => c.slot !== null).map(c => `${c.slot}:${c.id}:${c.rot}`).sort().join(' ');
const boardChanged = () => { st.round.agreed = []; };
const findCard = id => st.round.cards.find(c => c.id === id);
// Cards keep the way they look on YOUR screen when they cross between the tray and a turned board.
function moveCard(id, to) {
  const c = findCard(id); if (!c || c.locked) return;
  let rot = c.rot;
  if (c.slot === null && to !== null) rot = mod4(rot - boardTurn);
  if (c.slot !== null && to === null) rot = mod4(rot + boardTurn);
  selected = null;
  if (to === c.slot) return render();
  const there = to === null ? null : st.round.cards.find(x => x.slot === to);
  if (there && there.locked) return render();
  if (there) there.slot = c.slot;
  c.slot = to; c.rot = rot; boardChanged(); render();           // show it now; the server's copy follows
  act('move', { cardId: id, to, rot });
}
function turnCard(id) {
  const c = findCard(id); if (!c || c.locked) return;
  c.rot = mod4(c.rot + 1); boardChanged(); render();
  act('move', { cardId: id, to: c.slot, rot: c.rot });
}
const dropAt = (x, y) => {
  const t = document.elementFromPoint(x, y); if (!t) return null;
  return t.closest('.slot') || t.closest('.tray');
};
function cancelDrag() {
  if (!drag) return;
  if (drag.ghost) drag.ghost.remove();
  drag = null; $$('.over').forEach(e => e.classList.remove('over')); $$('.src').forEach(e => e.classList.remove('src'));
}
app.addEventListener('pointerdown', e => {
  const el = e.target.closest('.card.live');
  if (!el || !canPlay() || e.button || drag) return;
  drag = { id: el.dataset.id, pid: e.pointerId, x: e.clientX, y: e.clientY, turn: !!e.target.closest('.turn'), on: false };
});
addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.pid) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
    const el = $(`.card[data-id="${drag.id}"]`, app), c = findCard(drag.id); if (!el || !c || c.locked) return cancelDrag();
    drag.on = true; selected = null; $$('.sel').forEach(x => x.classList.remove('sel'));
    const g = drag.ghost = el.cloneNode(true); g.className = 'card ghost';
    g.style.setProperty('--c', el.offsetWidth + 'px'); drag.half = el.offsetWidth / 2;
    drag.q = c.rot + (c.slot === null ? 0 : boardTurn);
    el.classList.add('src'); document.body.append(g);
  }
  drag.ghost.style.transform = `translate(${e.clientX - drag.half}px,${e.clientY - drag.half}px) rotate(${drag.q * 90}deg)`;
  const t = dropAt(e.clientX, e.clientY);
  $$('.over').forEach(x => x !== t && x.classList.remove('over')); if (t) t.classList.add('over');
});
addEventListener('pointerup', e => {
  if (!drag || e.pointerId !== drag.pid) return;
  const d = drag, t = d.on ? dropAt(e.clientX, e.clientY) : null;
  cancelDrag();
  if (!canPlay()) return;
  if (d.on) { if (t) moveCard(d.id, t.dataset.slot === undefined ? null : +t.dataset.slot); return; }
  if (d.turn) return turnCard(d.id);
  pick(d.id);
});
addEventListener('pointercancel', cancelDrag);
function pick(id) {
  const c = findCard(id);
  if (selected && selected !== id && c && c.slot !== null) return moveCard(selected, c.slot);
  selected = selected === id ? null : id; render();
}
app.addEventListener('click', e => {
  const t = e.target.closest('[data-turn]'), r = e.target.closest('.ribbon'), k = e.target.closest('[data-kick]'), h = e.target.closest('[data-host]');
  if (t) return turnBoard(boardTurn + +t.dataset.turn);
  if (r) {
    edgeToTop(+r.dataset.edge);
    const i = $(`.clues input[data-e="${r.dataset.edge}"]`); if (i) i.focus({ preventScroll: true });
    return;
  }
  if (k) { if (confirm(`Remove ${player(k.dataset.kick).name} from the room?`)) act('kick', { id: k.dataset.kick }); return; }
  if (h) return act('host', { id: h.dataset.host });
  if (!selected || !canPlay() || e.target.closest('.card')) return;
  const s = e.target.closest('.slot'), tr = e.target.closest('.tray');
  if (s) moveCard(selected, +s.dataset.slot); else if (tr) moveCard(selected, null);
});
app.addEventListener('keydown', e => {
  const el = e.target.closest && e.target.closest('.card.live'); if (!el || !canPlay()) return;
  const id = el.dataset.id;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(id); }
  else if (e.key.toLowerCase() === 'r') turnCard(id);
  else if ('1234'.includes(e.key)) moveCard(id, mod4(+e.key - 1 - boardTurn));   // 1-4: clockwise from top left, as seen
  else if (e.key === '0' || e.key === 'Backspace') moveCard(id, null);
});

// The look is personal: each player picks their own on their own device.
const LOOKS = { quilt: 'Quilt', table: 'Tabletop' };
function setLook(l) {
  if (!LOOKS[l]) l = 'quilt';
  document.documentElement.dataset.look = l; store.set('xp-look', l);
  $('#lookBtn').textContent = 'Look: ' + LOOKS[l];
}
$('#lookBtn').onclick = () => setLook(document.documentElement.dataset.look === 'table' ? 'quilt' : 'table');
setLook(store.get('xp-look'));
$('#rulesBtn').onclick = () => $('#rules').showModal();

/* ---------- go ---------- */
const saved = store.get('xp', sessionStorage), asked = new URLSearchParams(location.search).get('room');
if (ready && saved && (!asked || asked.toUpperCase() === saved.code)) { me = saved; connect(); } else home();
