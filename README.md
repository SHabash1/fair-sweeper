# Fair sweeper

Minesweeper that offers a free rescue when no square can be proven safe.

## Run it

Open `index.html` in a browser. There is nothing to build or install.

To run the tests you need Node.js:

```bash
node engine.test.js   # takes a little while
```

## Files

| File | What it does |
| --- | --- |
| `index.html` | The page: layout, styles, and the code that handles clicks and drawing. |
| `engine.js` | The host (rules, mines), the player's view, and the solver. No page code, so it also runs in Node. |
| `engine.test.js` | Compares the solver with brute force and checks the host keeps the mines secret. |

`index.html` loads `engine.js` with a script tag, so keep the two files in the same folder.

Suggested reading order: the top of `engine.js` (the host/view picture), then the
script at the bottom of `index.html`, then `analyze` last.

## Host and view

The game is split in two so the mines can later live on a server.

| | Host | View |
| --- | --- | --- |
| Knows where the mines are | yes | **no** |
| Knows the numbers on open squares | yes | yes |
| Knows the player's flags | no | yes |
| Decides won or lost | yes | no |
| Runs the solver | only to check a rescue | yes, to show hints |

They talk with small JSON messages:

```
player -> host   {type: 'reveal', cells: [3, 7]}   open these squares
player -> host   {type: 'rescue'}                  ask for a free safe square
host -> player   {opened: [[index, number], ...], status, boom, mines, rescue}
```

`mines` in the reply is `null` until the game is over, then it lists every mine.
The host does not trust the player: bad indexes are ignored, and a rescue is only
granted if the host's own check says the player is really stuck.

Today both sides run in the same page. `Mines.localConnection(host)` pretends to
be a network connection: you call `send(message)` and get a promise of the reply.
To move the host to a server, write a connection with the same `send` that posts
the message over the network. The page code does not need to change.

The board is a flat list, so square `(x, y)` is at index `y * w + x`.

## What happens on a click

1. `act()` in `index.html` queues the move and `move()` runs it.
2. For an open number, `chord` lists the neighbors to open. For a flag, the view
   toggles it locally. Otherwise the square itself is the one to open.
3. The page sends `{type: 'reveal', cells}` to the host.
4. The host opens the squares. On the first reveal it places the mines, so the
   first click is always safe.
5. The reply goes through `applyUpdate`, which fills in the numbers on the view.
6. `Mines.check(view)` asks the solver for a verdict and `draw()` repaints.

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

## When the solver gives up

The search has a work limit. If a position is too complex, `analyze` returns
`complete: false` and its lists mean nothing. `Mines.check` turns this into the
verdict `'unknown'`, and the page shows a warning instead of a hint:

> Warning: this position is too complex to check, so it is unknown whether a safe
> square exists. No rescue is offered.

The verdicts are `'start'` (nothing open yet), `'safe'`, `'stuck'` and `'unknown'`.
The host also refuses a rescue when its own verdict is `'unknown'`.

## Things to know before adding a server

- The host is hidden from the page's code, but both still run in the player's
  browser, so someone using the developer tools could find the mines. Real
  secrecy only starts once the host runs on a server.
- A server has to keep one host per game, and handle `reveal` and `rescue`
  messages from each player.
- `analyze` and `check` only need a view, so the player's browser can keep
  running them for hints.
- For moving mines, the host would need a new message type, and every player's
  view would need the numbers around the moved mine updated. Today the host only
  reports squares that opened.
