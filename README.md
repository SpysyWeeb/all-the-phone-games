# All The Phone Games (ATPG)

A collection of small phone games for wasting time. Open it, play for thirty
seconds, put it down. No accounts, no ads, no network: everything stays on
the device.

## Games

- **Stack Tower** — tap to drop each block; whatever hangs over the edge is cut off.

## Install

Every push to `main` builds a debug APK. Open the latest run under
**Actions → Build APK** and download the `atpg-debug-apk` artifact.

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
