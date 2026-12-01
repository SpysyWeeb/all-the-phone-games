# All The Phone Games (ATPG)

A collection of small phone games for wasting time. Open it, play for thirty
seconds, put it down. No accounts, no ads, no tracking: scores and settings
stay on the device. The only network request the app makes is asking GitHub
whether a newer version exists.

## Games

- **Stack Tower** — tap to drop each block; whatever hangs over the edge is cut off, and perfect drops in a row win some back.
- **Lane Dodger** — slide your thumb between three lanes as obstacles come faster and faster, and now and then the gap jumps right across the road.
- **Squad Rush** — drag a squad that fires by itself; gates add soldiers and gold blocks hold upgrades.
- **Hold the Line** — send soldiers through multiplier gates to break the enemy bases before your line gives way.

## Install

Download the APK from the [latest release](https://github.com/SpysyWeeb/all-the-phone-games/releases/latest)
and open it on your Android phone. When a newer version is released, the menu
shows a banner. On Wi-Fi the update downloads by itself and installs with one
tap; on mobile data it downloads when you ask. Updating keeps your scores.

## Releasing

Version numbers follow `main.games.fixes`:

- `x.0.0` is a main release.
- `0.x.0` adds a game.
- `0.0.x` is a bug fix or an addition to an existing game.

To release, bump `version` in `package.json`, rename the `Unreleased` section
of `CHANGELOG.md` to that version, and push to `main`. The Release workflow sees a version with no
release yet, builds the APK, signs it with the key held in the
`ATPG_KEYSTORE_BASE64` and `ATPG_KEYSTORE_PASSWORD` repository secrets, and
publishes a GitHub release tagged `v<version>` with that changelog section as
its notes. Pushes that don't change the version release nothing.

## Develop

```sh
npm install
npm run dev      # play in a browser
npm run sync     # build and copy into the Android project
cd android && ./gradlew assembleDebug
```

The app is TypeScript and canvas, wrapped as an Android app with Capacitor.

## Adding a game

1. Create `src/games/<name>.ts` exporting a `GameDef` (see `src/shell/types.ts`).
2. Add it to the list in `src/games/index.ts`.

The shell provides the canvas, game loop, pause, score display, best-score
saving and the game-over screen. A game only implements `update`, `render` and
its touch handlers. It can also:

- call `env.choose` to pause and offer the player a pick, such as an upgrade;
- call `env.setNote` to add a line to the game-over screen, and set
  `scoreLabel` to say what its score counts;
- use `env.random()` instead of `Math.random()`, so a run can be replayed from
  a seed;
- provide a `preview` script: a few seconds of scripted play that stage the
  picture shown on the game's menu tile. The menu plays it off screen from a
  fixed seed and draws one frame, so tiles never go stale.

A game's `id` is the key its best score is saved under, so never change one
after release.

## Testing

`npm test` plays Squad Rush and Hold the Line headlessly with scripted players
from fixed seeds, and fails if how long they last drifts outside the intended
range. Run `node --experimental-strip-types tests/squad-rush.ts --report` or
`node --experimental-strip-types tests/hold-the-line.ts --report` to see the
numbers when tuning.

It also plays every game's `preview` script and fails if one ends the run or
draws nothing, since a change to a game's rules can quietly break its tile.

`npm test` runs every file directly in `tests/`; shared helpers live in
`tests/support/`. The build runs the tests on every push.
