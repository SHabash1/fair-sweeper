// The host: the side of the game that owns the secret. Everything in this file
// may read where the mines are, and the solver lives here too, so a player can't
// use it for free hints. When the game runs on a server, this is the file that
// goes on the server. (The messages it understands are listed in player.js.)
//
// What the host does:
//   - lays the mines out on the first click, opens squares, decides won or lost
//   - after every move, runs the solver and reports a "verdict" on the position
//   - grants a free "rescue" move, but only when its own verdict is 'stuck'
(function (root) {
  const { neighbors } = typeof module !== 'undefined' ? require('./board.js') : root.Mines;

  // Makes a host. The game state "s" lives inside this function and is not
  // reachable from outside: the only thing returned is handle(), which answers
  // messages. rng can be swapped for a seeded one so tests are repeatable.
  // options:
  //   hints   false = never report a verdict and never grant a rescue
  //           (for a mode where players get no help)
  //   budget  how much work the solver may do before giving up (for tests)
  function createHost(w, h, mines, rng = Math.random, options = {}) {
    const hints = options.hints !== false;
    // Everything hidden, no mines placed yet. boom is the square that
    // exploded (-1 means none). verdict is the solver's latest opinion.
    const s = { w, h, mines, rng, mine: Array(w * h).fill(false), open: Array(w * h).fill(false),
                placed: false, status: 'playing', boom: -1,
                hints, budget: options.budget, verdict: hints ? 'start' : null };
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
  // included once the game is over. The solver runs here, once per move that
  // opened something; other moves reuse the last verdict.
  function update(s, opened) {
    if (s.status !== 'playing' || !s.hints) s.verdict = null;
    else if (opened.length) s.verdict = check(hostView(s), s.budget);
    const over = s.status !== 'playing';
    return { opened, status: s.status, boom: s.boom, verdict: s.verdict,
             mines: over ? s.mine.flatMap((m, i) => (m ? [i] : [])) : null };
  }

  // The host's own copy of what the player can see, built from its state.
  // It has the same shape as the player's view, so the solver can read it.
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

  // A free move. It is only granted when the host's own verdict, from its own
  // analysis of the board, is 'stuck'. Whatever the player's page claims is
  // ignored, so asking for it can't be used as a hint on demand.
  // It uses s.mine to choose a square that is truly safe.
  function rescue(s) {
    if (s.status !== 'playing') return { rescue: -1, reason: 'not-stuck', verdict: null };
    if (!s.hints) return { rescue: -1, reason: 'no-hints', verdict: null };
    if (s.verdict !== 'stuck')
      return { rescue: -1, reason: s.verdict === 'unknown' ? 'unknown' : 'not-stuck', verdict: s.verdict };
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
      if (trial.status === 'won' || check(hostView(trial), 3e5) === 'safe') { pick = i; break; }
    }
    return { ...update(s, openSquare(s, pick)), rescue: pick };
  }

  // ---------------------------------------------------------------------------
  // THE SOLVER. The question: "what can a perfect player be certain of?"
  // It reads only a view (or the host's copy of one): numbers, board size, and
  // the total number of mines. It has two layers:
  //
  //   quick()    fast rules, the kind a person uses. Everything it finds is
  //              certain, but it can miss things.
  //   analyze()  an exact search that finds everything, but can be slow.
  //
  // check() runs quick() first and only calls analyze() when quick() finds
  // nothing, which is the case where we must prove the player is truly stuck.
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
  // ---------------------------------------------------------------------------

  // Fast rules. Each open number says "exactly <need> of these hidden cells are
  // mines". Three rules, repeated until nothing new turns up:
  //   1. need is 0: every cell in it is safe.
  //   2. need equals the number of cells: every cell in it is a mine.
  //   3. If one constraint's cells are all inside another's, the leftover cells
  //      hold the difference in mines. (Example: 1 touching {A,B}, and 1
  //      touching {A,B,C}: C holds 1 - 1 = 0 mines, so C is safe.)
  // Plus: once every mine is accounted for, all other hidden squares are safe.
  // Returns {safe, mines}. These lists are always correct, but may be incomplete.
  function quick(g) {
    const base = [];
    for (let i = 0; i < g.num.length; i++) {
      if (g.num[i] === null) continue;
      const cells = neighbors(g, i).filter(n => g.num[n] === null);
      if (cells.length) base.push({ cells, need: g.num[i] });
    }
    const hidden = [...g.num.keys()].filter(i => g.num[i] === null);
    const safe = new Set(), mine = new Set();
    let changed = true;
    const mark = (cells, set) => { for (const c of cells) if (!set.has(c)) { set.add(c); changed = true; } };

    while (changed) {
      changed = false;
      // Rebuild each constraint without the cells we have already settled.
      const reduced = [];
      for (const c of base) {
        const cells = c.cells.filter(n => !safe.has(n) && !mine.has(n));
        if (cells.length) reduced.push({ cells, need: c.need - c.cells.filter(n => mine.has(n)).length });
      }
      // Rules 1 and 2.
      for (const c of reduced) {
        if (c.need === 0) mark(c.cells, safe);
        else if (c.need === c.cells.length) mark(c.cells, mine);
      }
      // Rule 3. Any constraint containing A must contain A's first cell, so
      // only those are compared. idx maps a cell to the constraints holding it.
      const idx = new Map();
      reduced.forEach((c, k) => { for (const n of c.cells) (idx.get(n) || idx.set(n, []).get(n)).push(k); });
      for (const A of reduced) {
        for (const k of idx.get(A.cells[0])) {
          const B = reduced[k];
          if (B === A || B.cells.length <= A.cells.length || !A.cells.every(n => B.cells.includes(n))) continue;
          const diff = B.cells.filter(n => !A.cells.includes(n)), d = B.need - A.need;
          if (d === 0) mark(diff, safe);
          else if (d === diff.length) mark(diff, mine);
        }
      }
      // Every mine found: nothing else can be one.
      if (mine.size === g.mines) mark(hidden.filter(i => !mine.has(i)), safe);
    }
    return { safe: [...safe], mines: [...mine] };
  }

  // Exact deduction from what the player can see (open numbers + mine total).
  // Returns {safe, mines, complete}. complete=false means the search budget ran
  // out, so the lists are empty and mean nothing.
  function analyze(g, budget = 3e6) {
    // Step 1: turn every open number into a constraint, as in quick().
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
  //              The page warns the player instead of guessing.
  // The quick rules go first. If they find a safe square we are done, with no
  // exact search at all. Only when they find nothing do we run analyze(), which
  // is the only way to be sure the player is really stuck.
  function check(g, budget) {
    if (!g.num.some(n => n !== null)) return 'start';
    if (quick(g).safe.length) return 'safe';
    const a = analyze(g, budget);
    if (!a.complete) return 'unknown';
    return a.safe.length ? 'safe' : 'stuck';
  }

  // In the browser the page gets only createHost. The solver stays private to
  // this file. Tests run in Node and need the solver itself.
  if (typeof module !== 'undefined') module.exports = { createHost, quick, analyze, check };
  else root.Mines = Object.assign(root.Mines || {}, { createHost });
})(this);
