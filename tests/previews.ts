// Checks the picture each game stages for its menu tile.
//
// Every game's `preview` script is played headlessly, exactly as the menu
// plays it, and must leave the run still in progress (a tile showing the
// moment of losing is a poor advert) and drawable without errors. A game
// whose rules or timing change can silently break its script; this catches it.

import { games } from "../src/games/index.ts";
import { stagePreview } from "../src/shell/preview.ts";

declare const process: { exitCode?: number };

const failures: string[] = [];
for (const game of games) {
  try {
    const { instance, over } = stagePreview(game);
    if (over) failures.push(`${game.name}: the preview script lets the run end`);
    let drawn = 0;
    const context = new Proxy(
      {},
      {
        get: (_target, key) =>
          key === "createLinearGradient"
            ? () => ({ addColorStop() {} })
            : (..._args: unknown[]) => {
                drawn += 1;
              },
        set: () => true,
      },
    ) as unknown as CanvasRenderingContext2D;
    instance.render(context);
    if (drawn < 5) failures.push(`${game.name}: the preview draws almost nothing`);
  } catch (error) {
    failures.push(`${game.name}: the preview throws: ${String(error)}`);
  }
}

if (failures.length > 0) {
  console.error("Preview check failed:\n- " + failures.join("\n- "));
  process.exitCode = 1;
} else {
  console.log(`Preview check passed (${games.length} games).`);
}
