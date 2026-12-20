# Mawfish – a Portau engine

Named after the Plains of Eidolon fish that scoops up everything smaller swimming by.

A local move advisor for **Portau**, the card game in Warframe. It watches the game window,
reads both hands and the board, and recommends the best move – optionally drawn straight over
the game as a click-through overlay.

Nothing touches the game itself: the advisor only looks at a shared window/screenshot and reads
Warframe's own log file (`EE.log`). No memory reading, no input automation.

## Features

- **Image recognition** of hands and board (1 s live cadence via screen sharing,
  or a pasted/loaded screenshot). A rank-corner classifier reads the rank glyph in the card corner,
  with built-in seed templates and automatic learning from the board.
- **Log integration**: board, score, trades and whose turn it is come from `EE.log`
  (`%LOCALAPPDATA%\Warframe\EE.log`); the image only has to read the hands.
- **Engine**: expectimax search with iterative deepening in Web Workers; ranks by win chance
  when the game can end within the lookahead, otherwise by expected point balance.
- **Short reason** for every recommendation ("Why: …").
- **Overlay** (debug, optional): recognition boxes, best card and target slot highlighted,
  recommendation banner – only shown while Warframe is in front.
- **Win-rate tracker** and **draw log** (stored locally in `stats.json` / `draws.json`).
- Optional **vision model** (any OpenAI-compatible server, e.g. LM Studio) reads cards the
  classifier is unsure about.
- **Training frame collector** (temporary): saves frames plus recognition and log state to `frames/`.

## Rules implemented

13 slots A–K. A card goes on its own slot, a joker on any empty slot. Points 7 / 4 / 2 depending on
the neighbours. A matching card on the opponent's joker steals it (0 points). Trading costs 1 point,
max. 4 per game, not allowed with 0 points; a card received by trading can't be traded again in the
same turn.

## Requirements

- Windows, Python 3.9+ (standard library only), a Chromium-based browser
- Optional: [LM Studio](https://lmstudio.ai/) (or another OpenAI-compatible endpoint) with a
  vision model, default `http://localhost:1234`

## Usage

```
Portau-Berater.cmd
```

or `python server.py`, then open <http://localhost:8795>. Click **Share game window (live)** and pick
the Warframe window (21:9 recommended), or paste a screenshot with Ctrl+V.

Environment variables: `PORTAU_PORT`, `PORTAU_LLM`, `PORTAU_EELOG`, `PORTAU_STATS`, `PORTAU_DRAWS`,
`PORTAU_FRAMES`, `PORTAU_OVERLAY_TITLE`.

## Files

| File | Purpose |
| --- | --- |
| `server.py` | local web server: static files, EE.log long-poll, stats/draws storage, LLM proxy, overlay, frame collector |
| `index.html` | UI, game state, log handling, recommendation |
| `engine.js` | search engine (runs in Web Workers) |
| `vision.js` | image recognition (card detection, rank-corner classifier, learning) |
| `templates.js` | built-in recognition templates |
| `overlay.py` | click-through overlay window (tkinter) |
| `testbilder/` | test screenshots |

## Disclaimer

Yes, this can theoretically be used to gain an unfair advantage over other players. But given how much RNG is still involved and how useless chips still are, I think it's pretty safe to assume that there isn't any real advantage to be had here. Still, take the thing with a grain of salt and don't ruin other people's fun out there. Personally I just use it to collect data of cards drawn from the deck right now.
Also by that logic, AlecaFrame would give much more of an advantage due to how much it streamlines the trading process.
