// Board geometry, shared by the host and the player. It knows nothing about mines.
//
// Squares are numbered along the rows: square (x, y) is index y * width + x.
// Every file in this project is wrapped like this: a function that keeps its
// helpers private, then an export that works in Node (require) and in the
// browser (everything is collected on one global called Mines).
(function (root) {
  // Indexes of the up to 8 squares touching i, skipping any off the board.
  // g can be anything with w (width) and h (height).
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

  const api = { neighbors };
  if (typeof module !== 'undefined') module.exports = api; else root.Mines = Object.assign(root.Mines || {}, api);
})(this);
