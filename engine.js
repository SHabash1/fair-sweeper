// Minesweeper rules and solver. No page code, so it runs in a browser and in Node.
//
// The game is split into two sides, so the mines can later live on a server:
//
//   HOST  owns the secret: where the mines are. It places them on the first
//         click, opens squares, and decides won or lost. See createHost().
//   VIEW  is what the player knows: the numbers on opened squares and their own
//         flags. It never holds mine positions. The solver reads only this.
//         See createView().
//
// They talk with plain JSON messages, so the "connection" can later be a
// network socket instead of a function call:
//
//   player -> host   {type: 'reveal', cells: [3, 7]}   open these squares
//   player -> host   {type: 'rescue'}                  ask for a free safe square
//   host -> player   an "update":
//       { opened: [[index, number], ...],   squares that just opened, with their numbers
//         status:  'playing' | 'won' | 'lost',
//         boom:    index of the mine that was hit (-1 if none),
//         mines:   every mine index, but only once the game is over (else null),
//         rescue:  (rescue replies only) the square opened, or -1 if refused }
//
// Squares are numbered along the rows: square (x, y) is index y * width + x.
//
// The wrapper function keeps helpers private. The export at the bottom works
// both in Node (require) and in the browser (a global called Mines).
(function (root) {
  // Indexes of the up to 8 squares touching i, skipping any off the board.
  // g can be the host's state or a view: anything with w (width) and h (height).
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

  // ===========================================================================
  // HOST SIDE. Everything in this section may read where the mines are.
  // ===========================================================================

  // Makes a host. The game state "s" lives inside this function and is not
  // reachable from outside: the only thing returned is handle(), which answers
  // messages. rng can be swapped for a seeded one so tests are repeatable.
  function createHost(w, h, mines, rng = Math.random) {
    // Everything hidden, no mines placed yet. boom is the square that
    // exploded (-1 means none).
    const s = { w, h, mines, rng, mine: Array(w * h).fill(false), open: Array(w * h).fill(false),
                placed: false, status: 'playing', boom: -1 };
    return { handle: msg => handle(s, msg) };
  }

  // Mines are placed after the first click, keeping that square and its neighbors clear.
  function placeMines(s, first) {
    // "near" is the clicked square plus its neighbors. "..." unpacks a list.
    const near = new Set([first, ...neighbors(s, first)]);
    // Candidate squares for mines. On very crowded boards only the clicked square is spared.
    let pool = [...s.mine.keys()].filter(i => !near.has(i));
    if (pool.length < s.mines) pool = [...s.mine.keys()].filter(i => i !== first);
    // Partial Fisher-Yates shuffle: pick one random unused square per mine.
    for (let n = 0; n < s.mines; n++) {
      // pool[0..n-1] are already used. Pick any later square j, swap it into
      // position n, and put a mine there. No square can be picked twice.
      const j = n + Math.floor(s.rng() * (pool.length - n));
      [pool[n], pool[j]] = [pool[j], pool[n]];
      s.mine[pool[n]] = true;
    }
    s.placed = true;
  }

  // The number shown on a square: how many of its neighbors are mines.
  const hostCount = (s, i) => neighbors(s, i).filter(n => s.mine[n]).length;

  // Opens a square and returns the list of squares that opened, as
  // [index, number] pairs. A zero opens its neighbors too (flood fill).
  function openSquare(s, i) {
    // Ignore it if the game is over or the square is already open.
    if (s.status !== 'playing' || s.open[i]) return [];
    if (!s.placed) placeMines(s, i);
    if (s.mine[i]) { s.status = 'lost'; s.boom = i; return []; }
    // "stack" is a to-do list of squares to open. It starts with the clicked one.
    // (A list is used instead of recursion, which could overflow on big boards.)
    const opened = [], stack = [i];
    while (stack.length) {
      const c = stack.pop();
      if (s.open[c]) continue;
      s.open[c] = true;
      const n = hostCount(s, c);
      opened.push([c, n]);
      // A blank square has no mines around it, so all its neighbors are safe to
      // add to the to-do list. This is what opens large empty areas at once.
      if (n === 0) for (const x of neighbors(s, c)) if (!s.open[x]) stack.push(x);
    }
    // filter(Boolean) keeps only the true values, so this counts open squares.
    // You win when every square without a mine is open.
    if (s.open.filter(Boolean).length === s.w * s.h - s.mines) s.status = 'won';
    return opened;
  }

  // What the host tells the player after a move. Mine positions are only
  // included once the game is over.
  function update(s, opened) {
    const over = s.status !== 'playing';
    return { opened, status: s.status, boom: s.boom,
             mines: over ? s.mine.flatMap((m, i) => (m ? [i] : [])) : null };
  }

  // The host's own copy of what the player can see, built from its state.
  // It has the same shape as a view, so the solver can read it.
  function hostView(s) {
    return { w: s.w, h: s.h, mines: s.mines, num: s.open.map((o, i) => (o ? hostCount(s, i) : null)) };
  }

  // Answers one message from the player. The host never trusts the message:
  // bad indexes are skipped, and unknown requests get an error.
  function handle(s, msg) {
    if (msg && msg.type === 'reveal' && Array.isArray(msg.cells)) {
      const opened = [];
      for (const i of msg.cells)
        if (Number.isInteger(i) && i >= 0 && i < s.open.length) opened.push(...openSquare(s, i));
      return update(s, opened);
    }
    if (msg && msg.type === 'rescue') return rescue(s);
    return { error: 'unknown request' };
  }

  // A free move. The host only grants it when the player really is forced to
  // guess, so asking for it can't be used to peek at the mines.
  // It uses s.mine to choose a square that is truly safe.
  function rescue(s) {
    if (s.status !== 'playing') return { rescue: -1, reason: 'not-stuck' };
    const state = check(hostView(s));
    if (state !== 'stuck') return { rescue: -1, reason: state === 'unknown' ? 'unknown' : 'not-stuck' };
    const options = [...s.open.keys()].filter(i => !s.open[i] && !s.mine[i]);
    // Prefer squares next to opened ones, since their numbers are more useful.
    const border = options.filter(i => neighbors(s, i).some(n => s.open[n]));
    const ordered = [...border, ...options.filter(i => !border.includes(i))];
    let pick = ordered[0];
    // Try up to 40 candidates on a copy of the game before committing, and take
    // the first one that lets the player make logical progress again.
    for (const i of ordered.slice(0, 40)) {
      // slice() copies the open list, so testing a square doesn't change the real game.
      const trial = { ...s, open: s.open.slice() };
      openSquare(trial, i);
      if (trial.status === 'won' || analyze(hostView(trial), 3e5).safe.length) { pick = i; break; }
    }
    return { ...update(s, openSquare(s, pick)), rescue: pick };
  }

  // ===========================================================================
  // PLAYER SIDE. Nothing below this line may read where the mines are.
  // ===========================================================================

  // What the player knows at the start: nothing is open.
  //   num[i]      null while hidden, otherwise the number shown on the square
  //   flag[i]     the player's own flag (the host never sees flags)
  //   exposed[i]  a mine revealed after the game ended
  function createView(w, h, mines) {
    return { w, h, mines, num: Array(w * h).fill(null), flag: Array(w * h).fill(false),
             exposed: Array(w * h).fill(false), status: 'playing', boom: -1 };
  }

  // Applies an update from the host to the view.
  function applyUpdate(g, u) {
    for (const [i, n] of u.opened) { g.num[i] = n; g.flag[i] = false; }
    g.status = u.status; g.boom = u.boom;
    if (u.mines) for (const i of u.mines) g.exposed[i] = true;
  }

  // Only hidden squares can be flagged. Flags stay on the player's side.
  function toggleFlag(g, i) {
    if (g.status === 'playing' && g.num[i] === null) g.flag[i] = !g.flag[i];
  }

  // For an open number: if enough neighbors are flagged, returns the other
  // hidden neighbors, which the player can now open. Otherwise returns [].
  function chord(g, i) {
    if (g.num[i] === null) return [];
    const ns = neighbors(g, i);
    if (ns.filter(n => g.flag[n]).length !== g.num[i]) return [];
    return ns.filter(n => g.num[n] === null && !g.flag[n]);
  }

  // A fake connection to a host in the same page. send() takes a message and
  // returns a promise of the reply, just like a network call would. The copy
  // through JSON makes sure only plain data crosses, never a live reference
  // into the host. To use a real server, replace this with one that sends the
  // message over the network (fetch or a WebSocket) and returns its reply.
  function localConnection(host) {
    const copy = x => JSON.parse(JSON.stringify(x));
    return { send: async msg => copy(host.handle(copy(msg))) };
  }

  // ---------------------------------------------------------------------------
  // THE SOLVER. The question: "what can a perfect player be certain of?"
  // It reads only a view (or the host's copy of one): numbers, board size, and
  // the total number of mines.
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

  // Exact deduction from what the player can see (open numbers + mine total).
  // Flags are ignored because they can be wrong.
  // Returns {safe, mines, complete}. complete=false means the search budget ran
  // out, so the lists are empty and mean nothing.
  function analyze(g, budget = 3e6) {
    // Step 1: turn every open number into a constraint: "exactly <need> of these
    // hidden <cells> are mines". have/left track progress during the search.
    // In the example there are two constraints:
    //   { cells: [A, B],    need: 1 }
    //   { cells: [A, B, C], need: 1 }
    // "have" = mines placed so far, "left" = squares not decided yet.
    // byCell maps a hidden square to the constraints that mention it.
    const byCell = new Map();
    for (let i = 0; i < g.num.length; i++) {
      if (g.num[i] === null) continue;
      const cells = neighbors(g, i).filter(n => g.num[n] === null);
      if (!cells.length) continue;
      const c = { cells, need: g.num[i], have: 0, left: cells.length };
      // For each hidden square, remember which constraints involve it.
      // (If it has no list yet, make an empty one, then add to it.)
      for (const n of cells) (byCell.get(n) || byCell.set(n, []).get(n)).push(c);
    }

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
    for (let i = 0; i < g.num.length; i++) if (g.num[i] === null && !byCell.has(i)) away.push(i);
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

  // The solver's verdict on a position, as one word:
  //   'start'    nothing is open yet
  //   'safe'     at least one square is provably safe
  //   'stuck'    nothing is provably safe, so every move is a gamble
  //   'unknown'  the search ran out of budget, so the solver can't say.
  //              Callers should warn the player instead of guessing.
  // budget is passed on to analyze (a small one forces 'unknown' in tests).
  function check(g, budget) {
    if (!g.num.some(n => n !== null)) return 'start';
    const a = analyze(g, budget);
    if (!a.complete) return 'unknown';
    return a.safe.length ? 'safe' : 'stuck';
  }

  // Make the functions available to the page and to Node.
  const api = { neighbors, createHost, createView, applyUpdate, toggleFlag, chord, localConnection, analyze, check };
  if (typeof module !== 'undefined') module.exports = api; else root.Mines = api;
})(this);
