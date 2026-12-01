# All The Phone Games (ATPG)

A collection of small phone games for wasting time. Open it, play for thirty
seconds, put it down. No accounts, no ads, no tracking: scores and settings
stay on the device. The only network request the app makes is asking GitHub
whether a newer version exists.

## Games

- **Stack Tower** — tap to drop each block; whatever hangs over the edge is cut off.
- **Lane Dodger** — swipe between three lanes as obstacles come faster and faster.

## Install

Download the APK from the [latest release](https://github.com/SpysyWeeb/all-the-phone-games/releases/latest)
and open it on your Android phone. When a newer version is released, the menu
shows a banner linking to it; installing it over the old one keeps your scores.

## Releasing

Version numbers follow `main.games.fixes`:

- `x.0.0` is a main release.
- `0.x.0` adds a game.
- `0.0.x` is a bug fix or an addition to an existing game.

1. Bump `version` in `package.json` and merge to `main`.
2. Create a matching tag, e.g. `v0.2.0`: either push it with git, or draft a
   release on GitHub and let it create the tag.

The Release workflow builds the APK, signs it with the key held in the
`ATPG_KEYSTORE_BASE64` and `ATPG_KEYSTORE_PASSWORD` repository secrets, and
publishes it as a GitHub release.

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
saving and the game-over screen. A game only implements `update`, `render`
and its touch handlers.
