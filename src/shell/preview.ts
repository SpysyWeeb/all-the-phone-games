import type { GameDef, GameInstance } from "./types";

// Menu tiles show what a game looks like in play. Rather than shipping
// screenshots that go stale, each picture is made on the spot: a fresh run of
// the game is played off screen from a fixed seed, following the game's own
// `preview` script, and one frame of it is drawn. Pictures are kept for the
// rest of the session.

/** The phone screen every preview is staged on, in CSS pixels. */
export const PREVIEW_WIDTH = 360;
export const PREVIEW_HEIGHT = 640;
const STEP = 1 / 60;

const pictures = new Map<string, HTMLCanvasElement>();
const waiting: (() => void)[] = [];
let working = false;

function seeded(text: string): () => number {
  let a = 2166136261;
  for (let index = 0; index < text.length; index++) a = Math.imul(a ^ text.charCodeAt(index), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Plays a game's preview script against a fresh run with a fixed seed and
 * returns the run, ready to be drawn. `over` is true if the script let the run
 * end, which makes a poor picture. Also used by the tests.
 */
export function stagePreview(game: GameDef): { instance: GameInstance; over: boolean } {
  let over = false;
  let finger: [number, number] = [PREVIEW_WIDTH / 2, PREVIEW_HEIGHT / 2];
  const instance = game.create({
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    random: seeded(game.id),
    setScore() {},
    setNote() {},
    end() {
      over = true;
    },
    buzz() {},
    // A preview never answers a question; the game simply stays frozen there.
    choose: () => new Promise(() => {}),
    // A preview never sees or changes what the player has kept.
    saved: null,
    save() {},
    best: 0,
    submitBest() {},
  });
  const script = game.preview ?? ((player) => player.wait(3));
  script({
    width: PREVIEW_WIDTH,
    height: PREVIEW_HEIGHT,
    wait(seconds) {
      for (let elapsed = 0; elapsed < seconds && !over; elapsed += STEP) instance.update(STEP);
    },
    down(x, y) {
      finger = [x, y];
      if (!over) instance.pointerDown?.(x, y);
    },
    move(x, y) {
      finger = [x, y];
      if (!over) instance.pointerMove?.(x, y);
    },
    up() {
      if (!over) instance.pointerUp?.(...finger);
    },
  });
  return { instance, over };
}

function draw(game: GameDef, canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const { instance } = stagePreview(game);
  const scale = canvas.width / PREVIEW_WIDTH;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  instance.render(ctx);
}

// One picture per turn of the event loop, so the menu stays responsive while
// they are made.
function work(): void {
  const next = waiting.shift();
  if (!next) {
    working = false;
    return;
  }
  next();
  setTimeout(work, 0);
}

/**
 * Returns the canvas holding a game's preview picture. The first time it is
 * blank and is filled in a moment later; after that it is ready at once.
 */
export function previewOf(game: GameDef): HTMLCanvasElement {
  let canvas = pictures.get(game.id);
  if (canvas) return canvas;
  canvas = document.createElement("canvas");
  // Enough pixels for a half-width tile on this screen, and no more.
  const scale = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3) / 2;
  canvas.width = Math.round(PREVIEW_WIDTH * scale);
  canvas.height = Math.round(PREVIEW_HEIGHT * scale);
  pictures.set(game.id, canvas);
  const target = canvas;
  waiting.push(() => {
    try {
      draw(game, target);
    } catch {
      // A game that cannot stage a preview keeps a blank tile.
    }
  });
  if (!working) {
    working = true;
    setTimeout(work, 0);
  }
  return canvas;
}
