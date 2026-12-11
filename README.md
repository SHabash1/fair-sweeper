# Fair sweeper

Minesweeper that offers a free rescue when no square can be proven safe.

## Run it

Open `index.html` in a browser. There is nothing to build or install.

To run the tests you need Node.js:

```bash
node test.js   # takes a little while
```

## Files

| File | Runs on | What it does |
| --- | --- | --- |
| `index.html` | player | The page: layout, styles, and the code that handles clicks and drawing. |
| `player.js` | player | What the player knows (numbers, flags) and the code that sends moves. No mines, no solver. |
| `board.js` | both | How squares touch each other. Nothing else. |
| `host.js` | host | The rules, the mines, and the solver. |
| `test.js` | - | Compares the solver with brute force and checks the host keeps its secrets. |

`index.html` loads the three `.js` files with script tags, in the order `board.js`,
`host.js`, `player.js`, so keep them in the same folder.

Suggested reading order: the top of `player.js` (the messages), then the script at
the bottom of `index.html`, then `host.js` from the top, and `analyze` last.

## Host and player

The game is split in two so the mines can later live on a server.

| | Host | Player |
| --- | --- | --- |
| Knows where the mines are | yes | **no** |
| Knows the numbers on open squares | yes | yes |
| Knows the player's flags | no | yes |
| Decides won or lost | yes | no |
| Runs the solver | **yes, always** | **never** |

The player's page does not contain the solver. In the browser, `host.js` only
makes `createHost` available, and the solver stays private inside the file.

They talk with small JSON messages (full list at the top of `player.js`):

```
player -> host   {type: 'reveal', cells: [3, 7]}   open these squares
player -> host   {type: 'rescue'}                  ask for a free safe square
host -> player   {opened: [[index, number], ...], status, boom, mines, verdict, rescue}
```

After every move the host runs the solver and sends back a **verdict**, one of
`'start'`, `'safe'` (a safe square exists), `'stuck'` (every move is a gamble) or
`'unknown'` (the solver gave up). The page just shows it.

A rescue is only granted when the host's own latest verdict is `'stuck'`. Nothing
the player sends can change that, so a rescue can't be used as a hint on demand.
The host also ignores bad input, such as indexes that are off the board.

Options when making a host: `createHost(w, h, mines, rng, { hints: false })` turns
off verdicts and rescues for a mode where players get no help, and `budget` limits
how much work the solver may do.

Today both sides run in the same page. `Mines.localConnection(host)` pretends to
be a network connection: you call `send(message)` and get a promise of the reply.
To move the host to a server, put `board.js` and `host.js` on the server and write
a connection with the same `send` that posts the message over the network. The
page code does not need to change, and the page would stop loading `host.js`.

## What happens on a click

1. `act()` in `index.html` queues the move and `move()` runs it.
2. For an open number, `chord` lists the neighbors to open. For a flag, the view
   toggles it locally. Otherwise the square itself is the one to open.
3. The page sends `{type: 'reveal', cells}` to the host.
4. The host opens the squares. On the first reveal it places the mines, so the
   first click is always safe.
5. The host runs the solver on the new position and replies with the opened
   squares and the verdict.
6. `applyUpdate` fills in the numbers on the player's view and `draw()` repaints.

## How the solver works

It only uses what the player can see: the open numbers and the total mine count.
It has two layers.

**Layer 1, `quick`: the rules a person uses.** Each number says "exactly N of
these hidden squares are mines".

1. If N is 0, every square in it is safe.
2. If N equals the number of squares, they are all mines.
3. If one number's squares are all inside another's, the leftover squares hold the
   difference. Example: a `1` touching A and B, and a `1` touching A, B and C. C
   holds 1 - 1 = 0 mines, so C is safe.
4. Once every mine is found, all other hidden squares are safe.

It repeats until nothing new turns up. Everything it finds is certain, but it can
miss things. It is fast, and it settles most positions.

**Layer 2, `analyze`: an exact search.** It tries every mine/clear combination
that matches the numbers (backtracking) and finds everything, but it can be slow.
Squares linked through shared numbers are searched as a group, and the total
mine count is used to rule out combinations.

`check` runs layer 1 first. If that finds a safe square, the verdict is `'safe'`
with no search at all. Only when layer 1 finds nothing does it run layer 2, which
is the only way to prove the player is really stuck.

Measured on 200 simulated Expert games, the check is about 2.7 times quicker with
layer 1 than with the exact search alone.

## When the solver gives up

The exact search has a work limit. If a position is too complex, `analyze`
returns `complete: false`, and `check` gives the verdict `'unknown'`. The page
then shows a warning instead of a hint, and the host refuses rescues:

> Warning: this position is too complex to check, so it is unknown whether a safe
> square exists. No rescue is offered.

This happened in about 1 in 100 simulated Expert games. In those positions the
border is one big linked group of 70 to 90 squares. See below for a way to
handle that.

## Ideas for a stronger exact layer

Backtracking is exact but its cost can explode on one large linked group. Two
well known ways around that:

- **Frontier dynamic programming.** Walk along the border one square at a time and
  keep only the squares that still matter to an unfinished number. The cost
  depends on how wide that frontier is, not on how many layouts there are, and
  borders are usually thin rings. It also gives exact answers about the mine count.
- **A SAT solver.** Ask "can this square be a mine?" and "can it be clear?" for each
  square. Each answer can reuse layouts found earlier.

## Things to know before adding a server

- Both sides still run in the player's browser today, so someone using the
  developer tools could find the mines. Real secrecy only starts once the host
  runs on a server.
- A server has to keep one host per game, and handle `reveal` and `rescue`
  messages from each player.
- The solver runs on every move that opens something. On a server, that cost
  adds up with many players. The fast layer keeps it small, and a cap on the work
  (`budget`) keeps one hard position from stalling everyone.
- For moving mines, the host would need a new message type, and every player's
  view would need the numbers around the moved mine updated. Today the host only
  reports squares that opened.
