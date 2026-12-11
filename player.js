// The player's side of the game. Nothing in this file knows where the mines are,
// and it contains no solver. It keeps what the player can see and sends moves.
//
// The player talks to the host with plain JSON messages:
//
//   player -> host   {type: 'reveal', cells: [3, 7]}   open these squares
//   player -> host   {type: 'rescue'}                  ask for a free safe square
//   host -> player   an "update":
//       { opened:  [[index, number], ...],   squares that just opened, with their numbers
//         status:  'playing' | 'won' | 'lost',
//         boom:    index of the mine that was hit (-1 if none),
//         mines:   every mine index, but only once the game is over (else null),
//         verdict: the host's opinion of the position (see host.js), or null,
//         rescue:  (rescue replies only) the square opened, or -1 if refused,
//         reason:  (refused rescues only) why }
(function (root) {
  // The only thing shared with the host: how squares touch.
  const { neighbors } = typeof module !== 'undefined' ? require('./board.js') : root.Mines;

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
  // A page that talks to a real server would not load host.js at all.
  function localConnection(host) {
    const copy = x => JSON.parse(JSON.stringify(x));
    return { send: async msg => copy(host.handle(copy(msg))) };
  }

  const api = { createView, applyUpdate, toggleFlag, chord, localConnection };
  if (typeof module !== 'undefined') module.exports = api; else root.Mines = Object.assign(root.Mines || {}, api);
})(this);
