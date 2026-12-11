// Compares the solver with brute force on small random boards. Run: node engine.test.js
// The idea: check the fast solver against a slow one that is obviously correct.
const M = require('./engine.js');
// Seeded random numbers, so every run tests the same boards.
let seed = 1;
const rng = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
let positions = 0, forced = 0, failures = 0;
for (let t = 0; t < 4000; t++) {
  const w = 3 + (t % 3), h = 3 + ((t >> 2) % 2), mines = 1 + Math.floor(rng() * (w * h / 2));
  const g = M.createGame(w, h, mines, rng);
  M.reveal(g, Math.floor(rng() * w * h));
  for (let step = 0; step < 4 && g.status === 'playing'; step++) {
    // Brute force: try every way of placing the mines on the hidden squares, keep the
    // layouts that match the visible numbers, and count how often each square is a mine.
    const hidden = [...g.open.keys()].filter(i => !g.open[i]);
    const ones = new Map(hidden.map(i => [i, 0]));
    let total = 0;
    for (let mask = 0; mask < 1 << hidden.length; mask++) {
      const set = new Set(hidden.filter((_, j) => mask >> j & 1));
      if (set.size !== mines) continue;
      const fits = g.open.every((o, i) => !o || M.neighbors(g, i).filter(n => set.has(n)).length === M.count(g, i));
      if (!fits) continue;
      total++;
      for (const i of set) ones.set(i, ones.get(i) + 1);
    }
    // Safe = mine in 0 layouts. Certain mine = mine in all layouts.
    const a = M.analyze(g), s = x => x.sort((p, q) => p - q).join();
    positions++;
    const wantSafe = hidden.filter(i => ones.get(i) === 0);
    if (!wantSafe.length) forced++;
    if (s(a.safe) !== s(wantSafe) || s(a.mines) !== s(hidden.filter(i => ones.get(i) === total))) failures++;
    // Open a random safe square to reach a new position.
    const safeLeft = hidden.filter(i => !g.mine[i]);
    M.reveal(g, safeLeft[Math.floor(rng() * safeLeft.length)]);
  }
}
console.log({ positions, forced, failures });

// Speed and completeness on Expert boards, playing by logic plus rescues.
let games = 0, rescues = 0, gaveUp = 0, worst = 0, won = 0;
for (let t = 0; t < 200; t++) {
  const g = M.createGame(30, 16, 99, rng);
  M.reveal(g, 8 * 30 + 15); games++;
  while (g.status === 'playing') {
    const t0 = Date.now(), a = M.analyze(g);
    worst = Math.max(worst, Date.now() - t0);
    if (!a.complete) { gaveUp++; break; }
    if (a.safe.length) a.safe.forEach(i => M.reveal(g, i));
    else { if (M.rescue(g) < 0) break; rescues++; }
  }
  if (g.status === 'won') won++;
  if (g.status === 'lost') failures++;
}
console.log({ games, won, rescues, gaveUp, worstMs: worst, failures });
process.exit(failures ? 1 : 0);
