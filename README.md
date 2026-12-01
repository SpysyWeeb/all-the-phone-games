# All The Phone Games (ATPG)

A collection of small phone games for wasting time. Open it, play for thirty
seconds, put it down. No accounts, no ads, no tracking: scores and settings
stay on the device. The only network request the app makes is asking GitHub
whether a newer version exists.

## Games

- **Stack Tower** — tap to drop each block; whatever hangs over the edge is cut off, and perfect drops in a row win some back.
- **Lane Dodger** — slide your thumb between three lanes as obstacles come faster and faster, and now and then the gap jumps right across the road.
- **Squad Rush** — three lanes that swap jobs about every 40 seconds: stand on the blue pads to grow, break gold boxes for stronger shots, and keep the crowd off your line.
- **Hold the Line** — send soldiers through multiplier gates to break the enemy bases before your line gives way.
- **Unmix** — tap a column to lift its top colour and tap where it goes; make every column one colour, level after level.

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
- call `env.save` to keep its progress on the device and read it back from
  `env.saved` when a run starts (menu previews get nothing and keep nothing),
  read `env.best`, and call `env.submitBest` to record a best without ending
  the run;
- provide a `preview` script: a few seconds of scripted play that stage the
  picture shown on the game's menu tile. The menu plays it off screen from a
  fixed seed and draws one frame, so tiles never go stale.

A game's `id` is the key its best score and saved progress are kept under,
so never change one after release.

## Testing

`npm test` runs every test file in `tests/`:

- `tests/squad-rush.ts` plays Squad Rush headlessly with scripted players from
  fixed seeds and fails if how long they last drifts outside the intended
  bands, including players who look away for ten seconds early in a run. It
  also checks that the same seed gives every player the same world, that a
  pad counts only after the squad has stood in its lane for a moment, that
  no frame or second takes more than a set share of the squad, that box
  prices follow their curve, that a squad resting on a lane boundary does
  not flicker between lanes, that a cancelled touch never moves the squad,
  that the score adds up on the released game's scale, that each weapon
  level adds the damage it should and a vault-first player reaches the top
  one, that the squad stops at 300, that the menu picture shows no hint
  line, and that random fingers at several screen sizes and step sizes never break
  the game (no runaway numbers, no full pools, nothing jumping between lanes,
  every run ends).
- `tests/hold-the-line.ts` does the same balance check for Hold the Line.
- `tests/stack-tower.ts` and `tests/lane-dodger.ts` check those two games in
  the same way.
- `tests/previews.ts` plays every game's `preview` script and fails if one
  ends the run or draws nothing, since a change to a game's rules can quietly
  break its tile.

To see the numbers when tuning, run
`node --experimental-strip-types --no-warnings tests/squad-rush.ts --report`
(the full band table); the other games' test files take `--report` too.

It also checks Unmix: every level it tests is replayed by a separate checker
that shares no code with the game, so each one is proved solvable, and it
plays the game by taps to check undo, saving and the stuck message.
`tests/storage.ts` checks the saved progress the shell keeps for games, and
that a menu picture can neither read nor change it.

`npm test` runs every file directly in `tests/`; shared helpers live in
`tests/support/`. The build runs the tests on every push.
