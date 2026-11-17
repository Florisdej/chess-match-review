# Chess Match Review

A chess game review site that runs entirely in the browser. Load a game, and Stockfish grades every move (best, excellent, good, inaccuracy, mistake, missed chance, blunder), shows accuracy for both players, and explains what you should have played instead.

## Features

- **Import by username:** type a Chess.com or Lichess username and pick one of your recent games. You can also paste a PGN, paste a Lichess game link, or drop a `.pgn` file.
- **Move-by-move review:** evaluation bar, clickable advantage graph, a move list with grade markers, and pieces that slide as you step through.
- **Jump to mistakes:** buttons (or ↑ / ↓) skip straight between errors, for White, Black or both.
- **Better moves:** a ranked list of up to five moves that were better than the one played. Hover one to see it as an arrow on the board.
- **What if:** play out the line the engine preferred, or see how the opponent could punish the move that was played, with each step explained.

## Running it

It's a static site, but browsers won't start the engine from a `file://` page, so serve it locally:

```bash
python3 serve.py
```

Then open http://localhost:8765. `serve.py` turns off browser caching so a reload always picks up your latest changes.

Keyboard: ← / → step through moves, ↑ / ↓ jump between mistakes, F flips the board, Esc leaves a "what if" line.

## Third-party files (`vendor/`)

- `stockfish-19-lite-single.js` / `.wasm`: [Stockfish.js](https://github.com/nmrugg/stockfish.js), GPL-3.0.
- `chess.js`: [chess.js](https://github.com/jhlywa/chess.js), BSD-2-Clause.
- `pieces-staunty.svg`: the Staunty piece set from [Lichess](https://github.com/lichess-org/lila), via [cm-chessboard](https://github.com/shaack/cm-chessboard). CC BY-NC-SA 4.0, so non-commercial use only.
- `pieces.svg`: the standard Wikimedia Commons pieces, via cm-chessboard. CC BY-SA 3.0. Not used by the site at the moment.
