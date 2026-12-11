# Fair sweeper

Minesweeper that offers a free rescue when no square can be proven safe.

## Run it

You need Node.js to build and test. There are no packages to install.

```bash
node build.js         # writes index.html
node engine.test.js   # checks the solver (takes a little while)
```

Then open `index.html` in a browser.

## Files

| File | What it does |
| --- | --- |
| `engine.js` | Game rules and solver. No page code, so it also runs in Node. |
| `page.html` | Layout, styles, and the code that handles clicks and drawing. |
| `build.js` | Puts `engine.js` inside `page.html` to make `index.html`. |
| `engine.test.js` | Compares the solver with brute force. |
| `index.html` | Generated. Don't edit it by hand. |

Suggested reading order: `engine.js` down to `chord`, then the script at the bottom
of `page.html`, then `analyze`.

## How the game is stored

One object holds the game. The board is a flat array, so square `(x, y)` is at
index `y * w + x`. `mine`, `open` and `flag` are arrays of true/false.

## What happens on a click

1. `act()` in `page.html` receives the square.
2. It calls `chord`, `toggleFlag` or `reveal` in the engine.
3. On the first reveal, `placeMines` runs, so the first click is always safe.
4. `isForcedGuess` asks the solver whether any square is provably safe.
5. `draw()` repaints the board and shows the rescue button if needed.

## How the solver works

It only uses what the player can see: the open numbers and the total mine count.

1. **Constraints.** Each number says how many of its hidden neighbors are mines.
2. **Groups.** Hidden squares that share numbers are solved together. Separate
   areas are solved separately, which is much faster.
3. **Search.** For each group, try every mine/clear combination that satisfies
   the numbers.
4. **Mine count.** Discard combinations that don't fit the total number of mines.
5. **Verdict.** Never a mine means safe. Always a mine means mine.

Example: three hidden squares sit above two open 1s, with a wall on the left.

```
| A B C
| 1 1 ?
```

The left `1` says one of A or B is a mine. The middle `1` says only one of A, B
or C is a mine. That one is already A or B, so C is safe. A and B stay unknown
until something else decides them.

The search has a work limit. If a position is too complex to finish, `analyze`
returns `complete: false` and no rescue is offered.

## Things to know before adding multiplayer

- The browser currently holds the mine positions, so a player could read them.
  A server will need to own `g.mine` and send only what each player may see.
- `analyze`, `count` and `rescue` all read the game object directly, so they
  would run on that server.
- `analyze` recalculates from the current numbers every time, so moved mines
  won't confuse it. Anything a player worked out before the move may be wrong.
