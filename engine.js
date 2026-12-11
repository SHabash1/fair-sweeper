// Pure Minesweeper rules and solver. No DOM, so a server or mobile app can reuse it.
// The whole game is one plain object "g". The board is a flat array, so
// square (x, y) lives at index i = y * width + x.
//   g.mine[i]  is there a mine here?      g.open[i]  has it been revealed?
//   g.flag[i]  did the player flag it?    g.status   'playing' | 'won' | 'lost'
//
// The wrapper function keeps helpers private. The export at the bottom works
// both in Node (require) and in the browser (a global called Mines).
(function (root) {
  // Indexes of the up to 8 squares touching i, skipping any off the board.
  function neighbors(g, i) {
    const x = i % g.w, y = (i / g.w) | 0, out = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const a = x + dx, b = y + dy;
        if ((dx || dy) && a >= 0 && b >= 0 && a < g.w && b < g.h) out.push(b * g.w + a);
      }
    return out;
  }

  // rng can be swapped for a seeded one so tests are repeatable.
  function createGame(w, h, mines, rng = Math.random) {
    return { w, h, mines, rng, mine: Array(w * h).fill(false), open: Array(w * h).fill(false),
             flag: Array(w * h).fill(false), placed: false, status: 'playing', boom: -1 };
  }

  // Mines are placed after the first click, keeping that square and its neighbors clear.
  function placeMines(g, first) {
    const near = new Set([first, ...neighbors(g, first)]);
    // Candidate squares for mines. On very crowded boards only the clicked square is spared.
    let pool = [...g.mine.keys()].filter(i => !near.has(i));
    if (pool.length < g.mines) pool = [...g.mine.keys()].filter(i => i !== first);
    // Partial Fisher-Yates shuffle: pick one random unused square per mine.
    for (let n = 0; n < g.mines; n++) {
      const j = n + Math.floor(g.rng() * (pool.length - n));
      [pool[n], pool[j]] = [pool[j], pool[n]];
      g.mine[pool[n]] = true;
    }
    g.placed = true;
  }

  // The number shown on a square: how many of its neighbors are mines.
  const count = (g, i) => neighbors(g, i).filter(n => g.mine[n]).length;

  // Opens a square. A zero opens its neighbors too (flood fill). A stack is used
  // instead of recursion.
  function reveal(g, i) {
    if (g.status !== 'playing' || g.open[i] || g.flag[i]) return;
    if (!g.placed) placeMines(g, i);
    if (g.mine[i]) { g.status = 'lost'; g.boom = i; return; }
    const stack = [i];
    while (stack.length) {
      const c = stack.pop();
      if (g.open[c]) continue;
      g.open[c] = true; g.flag[c] = false;
      if (count(g, c) === 0) for (const n of neighbors(g, c)) if (!g.open[n]) stack.push(n);
    }
    if (g.open.filter(Boolean).length === g.w * g.h - g.mines) g.status = 'won';
  }

  // Only hidden squares can be flagged.
  function toggleFlag(g, i) {
    if (g.status === 'playing' && !g.open[i]) g.flag[i] = !g.flag[i];
  }

  // Opens the rest around a number once enough neighbors are flagged.
  function chord(g, i) {
    if (!g.open[i]) return;
    const ns = neighbors(g, i);
    if (ns.filter(n => g.flag[n]).length !== count(g, i)) return;
    for (const n of ns) reveal(g, n);
  }

  // Exact deduction from what the player can see (open numbers + mine total).
  // Flags are ignored because they can be wrong.
  // Returns {safe, mines, complete}. complete=false means the search budget ran out.
  function analyze(g, budget = 3e6) {
    // Step 1: turn every open number into a constraint: "exactly <need> of these
    // hidden <cells> are mines". have/left track progress during the search.
    // byCell maps a hidden square to the constraints that mention it.
    const cons = [], byCell = new Map();
    for (let i = 0; i < g.open.length; i++) {
      if (!g.open[i]) continue;
      const cells = neighbors(g, i).filter(n => !g.open[n]);
      if (!cells.length) continue;
      const c = { cells, need: count(g, i), have: 0, left: cells.length };
      cons.push(c);
      for (const n of cells) (byCell.get(n) || byCell.set(n, []).get(n)).push(c);
    }

    // Split the border into independent groups, ordered so neighbors are searched together.
    const seen = new Set(), groups = [];
    for (const start of byCell.keys()) {
      if (seen.has(start)) continue;
      const group = [start]; seen.add(start);
      for (let k = 0; k < group.length; k++)
        for (const c of byCell.get(group[k]))
          for (const n of c.cells) if (!seen.has(n)) { seen.add(n); group.push(n); }
      groups.push(group);
    }

    // Step 2: for each group, try every mine/no-mine assignment (backtracking),
    // abandoning a branch as soon as any number becomes impossible to satisfy.
    // For each possible mine total we record which squares were ever a mine
    // ("one") and ever clear ("zero"). nodes counts work against the budget.
    let nodes = 0;
    const solved = [];
    for (const cells of groups) {
      const val = [], totals = new Map(); // mines used -> {can1[], can0[]}
      (function search(k, used) {
        if (++nodes > budget) return;
        if (k === cells.length) {
          let t = totals.get(used);
          if (!t) totals.set(used, t = { one: [], zero: [] });
          for (let j = 0; j < k; j++) (val[j] ? t.one : t.zero)[j] = true;
          return;
        }
        const cs = byCell.get(cells[k]);
        // v = 0 tries "clear", v = 1 tries "mine".
        for (let v = 0; v <= 1; v++) {
          let ok = true;
          for (const c of cs) {
            c.have += v; c.left--;
            if (c.have > c.need || c.have + c.left < c.need) ok = false;
          }
          if (ok) { val[k] = v; search(k + 1, used + v); }
          for (const c of cs) { c.have -= v; c.left++; }
        }
      })(0, 0);
      if (nodes > budget) return { safe: [], mines: [], complete: false };
      solved.push({ cells, totals });
    }

    // Combine groups under the global mine count.
    // "away" squares are hidden squares that touch no open number.
    const away = [];
    for (let i = 0; i < g.open.length; i++) if (!g.open[i] && !byCell.has(i)) away.push(i);
    // pre[i] = mine totals possible from the groups before i; suf[i] = from group i
    // onward. Together they answer "what can all the OTHER groups add up to?"
    const add = (set, totals) => {
      const out = new Set();
      for (const a of set) for (const b of totals.keys()) out.add(a + b);
      return out;
    };
    const pre = [new Set([0])], suf = [];
    for (const s of solved) pre.push(add(pre[pre.length - 1], s.totals));
    suf[solved.length] = new Set([0]);
    for (let i = solved.length - 1; i >= 0; i--) suf[i] = add(suf[i + 1], solved[i].totals);
    // The border's total is valid if the leftover mines fit in the away squares.
    const fits = border => g.mines - border >= 0 && g.mines - border <= away.length;

    // Step 3: a square that is a mine in no valid layout is safe. One that is
    // clear in no valid layout is a mine. Anything else is unknown.
    const safe = [], mines = [];
    solved.forEach((s, gi) => {
      const can1 = [], can0 = [];
      for (const [k, t] of s.totals) {
        let ok = false;
        for (const a of pre[gi]) { for (const b of suf[gi + 1]) if (fits(a + b + k)) { ok = true; break; } if (ok) break; }
        if (!ok) continue;
        s.cells.forEach((_, j) => { if (t.one[j]) can1[j] = true; if (t.zero[j]) can0[j] = true; });
      }
      s.cells.forEach((c, j) => { if (!can1[j]) safe.push(c); else if (!can0[j]) mines.push(c); });
    });
    // Away squares are interchangeable, so they are all safe, all mines, or all unknown.
    const sums = [...pre[solved.length]].filter(fits);
    if (away.length) {
      if (sums.every(t => g.mines - t === 0)) safe.push(...away);
      else if (sums.every(t => g.mines - t === away.length)) mines.push(...away);
    }
    return { safe, mines, complete: true };
  }

  // True only when it is proven that every possible move is a gamble.
  function isForcedGuess(g) {
    if (!g.placed || g.status !== 'playing') return false;
    const a = analyze(g);
    return a.complete && a.safe.length === 0;
  }

  // Opens one safe square, preferring one that makes logical progress possible again.
  function rescue(g) {
    if (!isForcedGuess(g)) return -1;
    // Unlike analyze(), this looks at g.mine: it is the referee giving a free move.
    const options = [...g.open.keys()].filter(i => !g.open[i] && !g.mine[i]);
    const border = options.filter(i => neighbors(g, i).some(n => g.open[n]));
    const ordered = [...border, ...options.filter(i => !border.includes(i))];
    let pick = ordered[0];
    // Try up to 40 candidates on a copy of the board before committing.
    for (const i of ordered.slice(0, 40)) {
      const trial = { ...g, open: g.open.slice(), flag: g.flag.slice() };
      trial.flag[i] = false;
      reveal(trial, i);
      if (trial.status === 'won' || analyze(trial, 3e5).safe.length) { pick = i; break; }
    }
    g.flag[pick] = false;
    reveal(g, pick);
    return pick;
  }

  const api = { neighbors, createGame, placeMines, count, reveal, toggleFlag, chord, analyze, isForcedGuess, rescue };
  if (typeof module !== 'undefined') module.exports = api; else root.Mines = api;
})(this);
