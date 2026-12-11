// Run: node test.js
// The idea: check the fast solver against a slow one that is obviously correct,
// and check that the host keeps the mines and the solver to itself.
const fs = require('fs'), vm = require('vm');
const B = require('./board.js'), H = require('./host.js'), P = require('./player.js');

// Seeded random numbers, so every run tests the same boards.
let seed = 1;
const rng = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

let failures = 0;
const expect = (ok, what) => { if (!ok) { failures++; if (failures < 20) console.log('FAIL:', what); } };
const sorted = x => [...x].sort((p, q) => p - q).join();

// Starts a game the way the page does and returns helpers to play it.
function start(w, h, mines, options) {
  const host = H.createHost(w, h, mines, rng, options);
  const conn = P.localConnection(host);
  const view = P.createView(w, h, mines);
  // Sends a message, applies the reply to the view, and returns the reply.
  const send = async msg => { const r = await conn.send(msg); if (r.opened) P.applyUpdate(view, r); return r; };
  return { host, view, send };
}

// A hand-made position: num lists every square, null = hidden.
const position = (w, h, mines, num) => ({ w, h, mines, num });

(async () => {
  // --- 1. The solver against brute force, on small boards -------------------
  let positions = 0, forced = 0, refused = 0, rescued = 0;
  for (let t = 0; t < 4000; t++) {
    const w = 3 + (t % 3), h = 3 + ((t >> 2) % 2), mines = 1 + Math.floor(rng() * (w * h / 2));
    const { view, send } = start(w, h, mines);
    let reply = await send({ type: 'reveal', cells: [Math.floor(rng() * w * h)] });
    for (let step = 0; step < 4 && view.status === 'playing'; step++) {
      const hidden = [...view.num.keys()].filter(i => view.num[i] === null);
      // Brute force: try every way of placing the mines on the hidden squares, keep the
      // layouts that match the visible numbers, and count how often each square is a mine.
      const ones = new Map(hidden.map(i => [i, 0]));
      let total = 0;
      for (let mask = 0; mask < 1 << hidden.length; mask++) {
        const set = new Set(hidden.filter((_, j) => mask >> j & 1));
        if (set.size !== mines) continue;
        const fits = view.num.every((n, i) => n === null || B.neighbors(view, i).filter(x => set.has(x)).length === n);
        if (!fits) continue;
        total++;
        for (const i of set) ones.set(i, ones.get(i) + 1);
      }
      // Safe = mine in 0 layouts. Certain mine = mine in all layouts.
      const wantSafe = hidden.filter(i => ones.get(i) === 0);
      const wantMines = hidden.filter(i => ones.get(i) === total);
      const a = H.analyze(view), q = H.quick(view);
      positions++;
      if (!wantSafe.length) forced++;
      expect(sorted(a.safe) === sorted(wantSafe) && sorted(a.mines) === sorted(wantMines), 'analyze disagrees with brute force');
      // The quick rules may miss things, but must never claim anything false.
      expect(q.safe.every(i => wantSafe.includes(i)), 'quick() called a square safe that is not');
      expect(q.mines.every(i => wantMines.includes(i)), 'quick() called a square a mine that is not');
      // The host's verdict, as the player received it, must match the truth.
      expect(reply.verdict === (wantSafe.length ? 'safe' : 'stuck'), 'host verdict was ' + reply.verdict);
      if (wantSafe.length) {
        // The host must refuse a free move when a safe square exists.
        const r = await send({ type: 'rescue' });
        expect(r.rescue === -1, 'rescue granted when a safe square existed');
        refused++;
        // Open a random provably safe square to reach a new position.
        reply = await send({ type: 'reveal', cells: [wantSafe[Math.floor(rng() * wantSafe.length)]] });
        expect(view.status !== 'lost', 'a provably safe square was a mine');
      } else {
        // Forced guess: the host must grant a free move, and it must be safe.
        reply = await send({ type: 'rescue' });
        expect(reply.rescue >= 0 && view.status !== 'lost', 'rescue refused or hit a mine in a forced position');
        rescued++;
      }
    }
  }
  console.log({ positions, forced, refused, rescued });

  // --- 2. The quick rules and verdicts on hand-made positions ---------------
  {
    // 5x2 board. Top row hidden, bottom row open. Mines at top squares 1 and 3.
    //   ? ? ? ? ?
    //   1 1 2 1 1
    const g = position(5, 2, 2, [null, null, null, null, null, 1, 1, 2, 1, 1]);
    const q = H.quick(g);
    expect(sorted(q.safe) === '0,2,4' && sorted(q.mines) === '1,3', 'quick() missed the 1-1-2-1-1 pattern');
    expect(H.check(g, 1) === 'safe', 'quick rules should settle this even with no search budget');

    // 2x2 board, one mine somewhere among three hidden squares next to a 1:
    // a true guess. Nothing is provable.
    const guess = position(2, 2, 1, [1, null, null, null]);
    expect(H.quick(guess).safe.length === 0, 'quick() found a safe square in a pure guess');
    expect(H.check(guess) === 'stuck', 'a pure guess should be stuck');
    // With no budget the solver can't prove it, and must say so instead of guessing.
    expect(H.check(guess, 1) === 'unknown', 'check() should say unknown when out of budget');
    expect(H.analyze(guess, 1).complete === false, 'analyze() should report running out of budget');
    expect(H.check(position(9, 9, 10, Array(81).fill(null))) === 'start', 'empty board should say start');
  }

  // --- 3. The host keeps the mines and the solver to itself -----------------
  {
    const host = H.createHost(9, 9, 10, rng);
    expect(Object.keys(host).join() === 'handle', 'host exposes more than handle()');
    const { view, send } = start(9, 9, 10);
    expect(!('mine' in view), 'view contains mine positions');
    const r = await send({ type: 'reveal', cells: [40] });
    expect(r.mines === null, 'mines sent while the game is still on');
    expect(!JSON.stringify(r).includes('"mine"'), 'reply contains a mine field');
    // Lose on purpose: open squares until a mine goes off. Then the list is allowed.
    for (let i = 0; i < 81 && view.status === 'playing'; i++) await send({ type: 'reveal', cells: [i] });
    expect(view.status === 'lost' || view.status === 'won', 'game did not end');
    expect(view.status !== 'lost' || view.exposed.filter(Boolean).length === 10, 'mines not shown after losing');

    // In the browser, only createHost may be visible. Load the three files the
    // way index.html does, into a fresh context with no "module".
    const page = vm.createContext({});
    for (const f of ['board.js', 'host.js', 'player.js']) vm.runInContext(fs.readFileSync(f, 'utf8'), page);
    const names = Object.keys(page.Mines).sort().join();
    expect(names === 'applyUpdate,chord,createHost,createView,localConnection,neighbors,toggleFlag', 'browser exports: ' + names);
    // And player.js must not contain any solver code.
    expect(!/analyze|quick|check\(/.test(fs.readFileSync('player.js', 'utf8').replace(/\/\/.*$/gm, '')), 'solver code in player.js');
  }

  // --- 4. The host does not trust the player ---------------------------------
  {
    const { view, send } = start(9, 9, 10);
    const bad = await send({ type: 'reveal', cells: [-1, 81, 1.5, 'x', null, 1e9] });
    expect(bad.opened.length === 0 && bad.status === 'playing', 'bad cells were accepted');
    expect((await send({ type: 'rescue' })).rescue === -1, 'rescue granted before the game started');
    expect((await send({ type: 'nonsense' })).error, 'unknown request not rejected');
    expect((await send(null)).error, 'null request not rejected');
    expect(view.num.every(n => n === null), 'bad requests changed the board');
  }

  // --- 5. Options: no hints, and a tiny solver budget ------------------------
  {
    const { view, send } = start(9, 9, 10, { hints: false });
    const r = await send({ type: 'reveal', cells: [40] });
    expect(r.verdict === null, 'verdict sent in a no-hints game');
    const x = await send({ type: 'rescue' });
    expect(x.rescue === -1 && x.reason === 'no-hints', 'rescue granted in a no-hints game');
  }
  {
    // With almost no budget the host can still say "safe" when the quick rules
    // find something, and says "unknown" (and refuses a rescue) otherwise.
    let sawUnknown = false;
    for (let t = 0; t < 300 && !sawUnknown; t++) {
      const { view, send } = start(9, 9, 10, { budget: 1 });
      let r = await send({ type: 'reveal', cells: [40] });
      for (let step = 0; step < 60 && view.status === 'playing'; step++) {
        if (r.verdict === 'unknown') {
          const x = await send({ type: 'rescue' });
          expect(x.rescue === -1 && x.reason === 'unknown' && x.verdict === 'unknown', 'rescue not refused on unknown');
          sawUnknown = true; break;
        }
        expect(r.verdict === 'safe', 'with a tiny budget the verdict should be safe or unknown, got ' + r.verdict);
        r = await send({ type: 'reveal', cells: [H.quick(view).safe[0]] });
      }
    }
    expect(sawUnknown, 'never saw an unknown verdict with a tiny budget');
  }

  // --- 6. Whole games on Expert boards ---------------------------------------
  // exactOnlyGaveUp: games where the exact search alone would have run out of
  // budget at some point. unknown: games where the host's verdict was unknown.
  let games = 0, won = 0, rescues = 0, exactOnlyGaveUp = 0, unknown = 0, worstMs = 0;
  for (let t = 0; t < 200; t++) {
    const { view, send } = start(30, 16, 99);
    const timed = async msg => { const t0 = Date.now(), r = await send(msg); worstMs = Math.max(worstMs, Date.now() - t0); return r; };
    let r = await timed({ type: 'reveal', cells: [8 * 30 + 15] }); games++;
    let flagged = false;
    while (view.status === 'playing') {
      if (!flagged && !H.analyze(view).complete) { flagged = true; exactOnlyGaveUp++; }
      if (r.verdict === 'unknown') { unknown++; break; }
      if (r.verdict === 'safe') {
        const q = H.quick(view).safe;
        r = await timed({ type: 'reveal', cells: q.length ? q : H.analyze(view).safe });
      } else {
        r = await timed({ type: 'rescue' });
        if (r.rescue < 0) break;
        rescues++;
      }
    }
    if (view.status === 'won') won++;
    expect(view.status !== 'lost', 'lost an Expert game by following the solver');
  }
  console.log({ games, won, rescues, exactOnlyGaveUp, unknown, worstMs, failures });
  process.exit(failures ? 1 : 0);
})();
