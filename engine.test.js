// Run: node engine.test.js
// The idea: check the fast solver against a slow one that is obviously correct,
// and check that the host never leaks the mines.
const M = require('./engine.js');

// Seeded random numbers, so every run tests the same boards.
let seed = 1;
const rng = () => (seed = (seed * 48271) % 2147483647) / 2147483647;

let failures = 0;
const expect = (ok, what) => { if (!ok) { failures++; console.log('FAIL:', what); } };

// Starts a game the way the page does and returns helpers to play it.
function start(w, h, mines) {
  const host = M.createHost(w, h, mines, rng);
  const conn = M.localConnection(host);
  const view = M.createView(w, h, mines);
  // Sends a message, applies the reply to the view, and returns the reply.
  const send = async msg => { const r = await conn.send(msg); if (!r.error && r.opened) M.applyUpdate(view, r); return r; };
  return { host, view, send };
}

(async () => {
  // --- 1. The solver against brute force, on small boards -------------------
  let positions = 0, forced = 0, refused = 0, rescued = 0;
  for (let t = 0; t < 4000; t++) {
    const w = 3 + (t % 3), h = 3 + ((t >> 2) % 2), mines = 1 + Math.floor(rng() * (w * h / 2));
    const { view, send } = start(w, h, mines);
    await send({ type: 'reveal', cells: [Math.floor(rng() * w * h)] });
    for (let step = 0; step < 4 && view.status === 'playing'; step++) {
      const hidden = [...view.num.keys()].filter(i => view.num[i] === null);
      // Brute force: try every way of placing the mines on the hidden squares, keep the
      // layouts that match the visible numbers, and count how often each square is a mine.
      const ones = new Map(hidden.map(i => [i, 0]));
      let total = 0;
      for (let mask = 0; mask < 1 << hidden.length; mask++) {
        const set = new Set(hidden.filter((_, j) => mask >> j & 1));
        if (set.size !== mines) continue;
        const fits = view.num.every((n, i) => n === null || M.neighbors(view, i).filter(x => set.has(x)).length === n);
        if (!fits) continue;
        total++;
        for (const i of set) ones.set(i, ones.get(i) + 1);
      }
      // Safe = mine in 0 layouts. Certain mine = mine in all layouts.
      const a = M.analyze(view), s = x => x.sort((p, q) => p - q).join();
      const wantSafe = hidden.filter(i => ones.get(i) === 0);
      positions++;
      if (!wantSafe.length) forced++;
      expect(s(a.safe) === s(wantSafe) && s(a.mines) === s(hidden.filter(i => ones.get(i) === total)),
             'solver disagrees with brute force');
      expect(M.check(view) === (wantSafe.length ? 'safe' : 'stuck'), 'check() gave the wrong word');
      if (wantSafe.length) {
        // The host must refuse a free move when a safe square exists.
        const r = await send({ type: 'rescue' });
        expect(r.rescue === -1, 'rescue granted when a safe square existed');
        refused++;
        // Open a random provably safe square to reach a new position.
        await send({ type: 'reveal', cells: [wantSafe[Math.floor(rng() * wantSafe.length)]] });
        expect(view.status !== 'lost', 'a provably safe square was a mine');
      } else {
        // Forced guess: the host must grant a free move, and it must be safe.
        const r = await send({ type: 'rescue' });
        expect(r.rescue >= 0 && view.status !== 'lost', 'rescue refused or hit a mine in a forced position');
        rescued++;
      }
    }
  }
  console.log({ positions, forced, refused, rescued });

  // --- 2. The host keeps the mines secret -----------------------------------
  {
    const host = M.createHost(9, 9, 10, rng);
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
  }

  // --- 3. The host does not trust the player ---------------------------------
  {
    const { view, send } = start(9, 9, 10);
    const bad = await send({ type: 'reveal', cells: [-1, 81, 1.5, 'x', null, 1e9] });
    expect(bad.opened.length === 0 && bad.status === 'playing', 'bad cells were accepted');
    expect((await send({ type: 'rescue' })).rescue === -1, 'rescue granted before the game started');
    expect((await send({ type: 'nonsense' })).error, 'unknown request not rejected');
    expect((await send(null)).error, 'null request not rejected');
    expect(view.num.every(n => n === null), 'bad requests changed the board');
  }

  // --- 4. The warning when the solver gives up -------------------------------
  {
    const { view, send } = start(16, 16, 40);
    await send({ type: 'reveal', cells: [8 * 16 + 8] });
    const a = M.analyze(view, 1);
    expect(a.complete === false && a.safe.length === 0, 'analyze did not report running out of budget');
    expect(M.check(view, 1) === 'unknown', 'check() did not say unknown when out of budget');
    expect(M.check(M.createView(9, 9, 10)) === 'start', 'check() on an empty board should say start');
  }

  // --- 5. Whole games on Expert boards ---------------------------------------
  let games = 0, rescues = 0, unknown = 0, worst = 0, won = 0;
  for (let t = 0; t < 200; t++) {
    const { view, send } = start(30, 16, 99);
    await send({ type: 'reveal', cells: [8 * 30 + 15] }); games++;
    while (view.status === 'playing') {
      const t0 = Date.now(), a = M.analyze(view);
      worst = Math.max(worst, Date.now() - t0);
      if (!a.complete) { unknown++; break; }
      if (a.safe.length) await send({ type: 'reveal', cells: a.safe });
      else { const r = await send({ type: 'rescue' }); if (r.rescue < 0) break; rescues++; }
    }
    if (view.status === 'won') won++;
    expect(view.status !== 'lost', 'lost an Expert game by following the solver');
  }
  console.log({ games, won, rescues, unknown, worstMs: worst, failures });
  process.exit(failures ? 1 : 0);
})();
