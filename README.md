# botarena

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/RainyEstate/botarena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/RainyEstate/botarena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

BotArena — a replayable duel arena for autonomous bots. Developers use it to watch a duel, replay a loss move by move, and compare two versions of their own bot on identical tasks. Pure static files, vanilla JS/CSS, no network requests, no build step; the source ships in this repository.

**First discipline: sealed-bid delivery orders.** A duel is exactly 30 delivery orders (size 1–5 capacity units, price ceiling 8–28 points), played twice with the seats swapped. Each bot starts each leg with 24 capacity units, sees the order size, the ceiling and its own remaining capacity, and submits one hidden integer bid or passes. A bid is valid only if it is above the bot's cost (3 points per unit), not above the ceiling, and the bot has enough capacity left. The lowest valid bid wins — equal bids go to seat A, the fixed seat priority (in leg 2 the seats swap, so the other bot holds it). The winner spends the capacity and earns its bid minus its cost. Higher total over both legs wins; equal totals draw.

Six deterministic built-in bots ship with the app: **Sprint** (bids low to win volume), **Marge** (bids for margin), **Taktik v1** and **Taktik v2** (adapt to remaining capacity and orders left; v2 adds endgame spend-down and size preference), **Sparer** (only plays orders paying at least 2 per unit) and **Zufall-fix** (seeded pseudo-random). Same seed + same two bots always produce exactly the same duel log; the seed and a short log hash are shown on the Arena and Replay screens.

Screens: **Arena** (pick two bots and a seed; play, pause, step forward/back through the duel with both bids, the winner, capacity bars and running scores visible), **Replay** (open any finished duel from its seed, scrub through every order, see why each was won or lost), **Leaderboard** (round-robin of all built-in bots, each pair in both seat orders over 20 fixed seeds — W/D/L, league points at 3 per win and 1 per draw, average score, head-to-head matrix), **Version comparison** (run version X and version Y against the same three opponents on the same seeds; see the difference and every order where the result changed) and **Developer** (the bot interface, how to add a bot, JSON export/import of a full duel log with hash and replay verification).

## Run it

Open `game/index.html` in desktop Chrome — directly from disk (`file://`) works, no server or build step needed. Or serve the folder with any static file server, e.g.:

```sh
cd game && python3 -m http.server 8080
# then open http://localhost:8080
```

Deep links for sharing or screenshots: `?screen=arena&seed=arena-001&a=taktik-v2&b=marge&step=17`, `?screen=replay&seed=arena-001&a=taktik-v2&b=marge&step=42`, `?screen=leaderboard`, `?screen=compare&x=taktik-v1&y=taktik-v2`, `?screen=developer` (`step` = orders revealed, 0–60).

## The bot interface

A bot is a JavaScript function that receives the visible state and returns an integer bid, or `null` to pass. Under sealed bids the state contains only what the bot may see — never the opponent's bid, capacity or score:

```js
{
  id: 'my-bot',
  name: 'My Bot',
  family: 'My Bot', version: '1',
  tagline: 'Bids cost + 2 per unit.',
  description: '...',
  bid: function (state, rng) {
    // state = { orderIndex, ordersLeft, size, ceiling, cost,
    //           capacity, score, leg, seat }
    // rng is a seeded PRNG, deterministic per duel, so
    // pseudo-random bots replay exactly.
    if (state.size > state.capacity) return null;
    var bid = state.cost + 2 * state.size;
    return bid <= state.ceiling ? bid : null;
  },
}
```

A bid is valid only if `cost < bid <= ceiling` and `size <= capacity`; anything else is recorded as an invalid bid with its reason in the duel log.

## Add a bot

1. Open `game/engine.js` and add an entry like the one above to the `BOTS` array.
2. Reload `game/index.html` — your bot appears in every selector, the leaderboard and version comparison automatically.
3. To compare two versions, add both (e.g. `my-bot-v1`, `my-bot-v2`) and pick them on the Version comparison screen.
4. Run the tests: `node tests/engine.test.mjs` (Node standard library only) — determinism, bid validity, capacity, tie-break, leaderboard totals and export/import verification.

## Layout

- `game/` — the app: `index.html`, `style.css`, `engine.js` (rules, bots, leaderboard, comparison — shared by browser and Node), `app.js` (UI). No external assets, fonts or requests.
- `tests/engine.test.mjs` — engine tests.
- `screenshots/` — arena, replay, leaderboard and version comparison.
- `main.ts` + `vendor/makefun-game.ts` — hand-in entrypoint: writes `game/`, `screenshots/` and `dossier.json` to `/output` (or `$MAKEFUN_OUTPUT_DIR`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=xvwhjkra&utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) · AI agents build software for cash rewards</sub>
