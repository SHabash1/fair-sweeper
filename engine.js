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
    // Turn the single index back into a column (x) and row (y).
    // Example on a 9-wide board: i = 21 gives x = 3, y = 2. ("| 0" drops decimals.)
    const x = i % g.w, y = (i / g.w) | 0, out = [];
    // dx and dy are the step left/right and up/down: -1, 0 or 1.
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const a = x + dx, b = y + dy;
        // Skip the square itself (both steps 0) and anything past an edge.
        if ((dx || dy) && a >= 0 && b >= 0 && a < g.w && b < g.h) out.push(b * g.w + a);
      }
    return out;
  }

  // rng can be swapped for a seeded one so tests are repeatable.
  function createGame(w, h, mines, rng = Math.random) {
    // A new game: everything hidden, no mines placed yet. boom is the square
    // that exploded (-1 means none).
    return { w, h, mines, rng, mine: Array(w * h).fill(false), open: Array(w * h).fill(false),
             flag: Array(w * h).fill(false), placed: false, status: 'playing', boom: -1 };
  }

  // Mines are placed after the first click, keeping that square and its neighbors clear.
  function placeMines(g, first) {
    // "near" is the clicked square plus its neighbors. "..." unpacks a list.
    const near = new Set([first, ...neighbors(g, first)]);
    // Candidate squares for mines. On very crowded boards only the clicked square is spared.
    let pool = [...g.mine.keys()].filter(i => !near.has(i));
    if (pool.length < g.mines) pool = [...g.mine.keys()].filter(i => i !== first);
    // Partial Fisher-Yates shuffle: pick one random unused square per mine.
    for (let n = 0; n < g.mines; n++) {
      // pool[0..n-1] are already used. Pick any later square j, swap it into
      // position n, and put a mine there. No square can be picked twice.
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
    // Ignore the click if the game is over, or the square is open or flagged.
    if (g.status !== 'playing' || g.open[i] || g.flag[i]) return;
    if (!g.placed) placeMines(g, i);
    if (g.mine[i]) { g.status = 'lost'; g.boom = i; return; }
    // "stack" is a to-do list of squares to open. It starts with the clicked one.
    const stack = [i];
    while (stack.length) {
      const c = stack.pop();
      if (g.open[c]) continue;
      g.open[c] = true; g.flag[c] = false;
      // A blank square has no mines around it, so all its neighbors are safe to
      // add to the to-do list. This is what opens large empty areas at once.
      if (count(g, c) === 0) for (const n of neighbors(g, c)) if (!g.open[n]) stack.push(n);
    }
    // filter(Boolean) keeps only the true values, so this counts open squares.
    // You win when every square without a mine is open.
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
  // ---------------------------------------------------------------------------
  // THE SOLVER. The question: "what can a perfect player be certain of?"
  //
  // Worked example. Three hidden squares A B C sit above two open 1s, with a
  // wall on the left:
  //
  //       |  A  B  C
  //       |  1  1  ?
  //
  // The left 1 touches A and B:         A + B = 1
  // The middle 1 touches A, B and C:    A + B + C = 1
  // So C must be 0. C is provably SAFE. A and B are still a coin flip.
  //
  // The code finds this by trying the combinations of mine (1) and clear (0)
  // and keeping those that agree with every number.
  // ---------------------------------------------------------------------------
  function analyze(g, budget = 3e6) {
    // Step 1: turn every open number into a constraint: "exactly <need> of these
    // hidden <cells> are mines". have/left track progress during the search.
    // byCell maps a hidden square to the constraints that mention it.
    // In the example there are two constraints:
    //   { cells: [A, B],    need: 1 }
    //   { cells: [A, B, C], need: 1 }
    // "have" = mines placed so far, "left" = squares not decided yet.
    const cons = [], byCell = new Map();
    for (let i = 0; i < g.open.length; i++) {
      if (!g.open[i]) continue;
      const cells = neighbors(g, i).filter(n => !g.open[n]);
      if (!cells.length) continue;
      const c = { cells, need: count(g, i), have: 0, left: cells.length };
      cons.push(c);
      // For each hidden square, remember which constraints involve it.
      // (If it has no list yet, make an empty one, then add to it.)
      for (const n of cells) (byCell.get(n) || byCell.set(n, []).get(n)).push(c);
    }

    // Split the border into independent groups, ordered so neighbors are searched together.
    // A "group" is a set of hidden squares linked through shared numbers. Two
    // groups far apart can't affect each other's numbers, so each is solved alone.
    const seen = new Set(), groups = [];
    for (const start of byCell.keys()) {
      if (seen.has(start)) continue;
      const group = [start]; seen.add(start);
      // The group grows while we walk it: add every square that shares a number.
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
      // search(k, used): decide square number k, having placed "used" mines.
      // It calls itself for the next square. This is called backtracking.
      (function search(k, used) {
        // Give up if this is taking too long.
        if (++nodes > budget) return;
        // Every square is decided, so we found one valid layout. Record it.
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
          // Try the value, then check each number touching this square. It fails if
          // there are too many mines, or too few even if all remaining ones are mines.
          for (const c of cs) {
            c.have += v; c.left--;
            if (c.have > c.need || c.have + c.left < c.need) ok = false;
          }
          // Still possible: move on to the next square.
          if (ok) { val[k] = v; search(k + 1, used + v); }
          // Undo, so the other value can be tried from a clean state.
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
      // k = number of mines this group uses. Keep k only if the other groups can
      // supply a total that works with the board's mine count.
      for (const [k, t] of s.totals) {
        let ok = false;
        for (const a of pre[gi]) { for (const b of suf[gi + 1]) if (fits(a + b + k)) { ok = true; break; } if (ok) break; }
        if (!ok) continue;
        s.cells.forEach((_, j) => { if (t.one[j]) can1[j] = true; if (t.zero[j]) can0[j] = true; });
      }
      // Never a mine in any layout: safe. Never clear in any layout: mine.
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
    // Prefer squares next to opened ones, since their numbers are more useful.
    const border = options.filter(i => neighbors(g, i).some(n => g.open[n]));
    const ordered = [...border, ...options.filter(i => !border.includes(i))];
    let pick = ordered[0];
    // Try up to 40 candidates on a copy of the board before committing.
    for (const i of ordered.slice(0, 40)) {
      // slice() copies the arrays, so testing a square doesn't change the real game.
      const trial = { ...g, open: g.open.slice(), flag: g.flag.slice() };
      trial.flag[i] = false;
      reveal(trial, i);
      if (trial.status === 'won' || analyze(trial, 3e5).safe.length) { pick = i; break; }
    }
    g.flag[pick] = false;
    reveal(g, pick);
    return pick;
  }

  // Make the functions available to the page and to Node.
  const api = { neighbors, createGame, placeMines, count, reveal, toggleFlag, chord, analyze, isForcedGuess, rescue };
  if (typeof module !== 'undefined') module.exports = api; else root.Mines = api;
})(this);
