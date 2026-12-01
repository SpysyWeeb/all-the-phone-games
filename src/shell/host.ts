import { buzz } from "./feedback";
import { getBest, submitScore } from "./storage";
import type { GameDef, GameInstance } from "./types";

type State = "playing" | "paused" | "over";

export interface Host {
  /** Handles the Android back button: pause first, then leave. */
  back(): void;
  /** Pause if a run is in progress (app sent to background). */
  pause(): void;
  destroy(): void;
}

/** Runs one game full-screen: canvas, loop, HUD, pause and game-over screens. */
export function runGame(root: HTMLElement, game: GameDef, onExit: () => void): Host {
  const screen = document.createElement("main");
  screen.className = "host";
  screen.innerHTML = `
    <canvas class="host-canvas"></canvas>
    <div class="hud">
      <button type="button" class="hud-pause" aria-label="Pause">II</button>
      <span class="hud-score">0</span>
    </div>
    <div class="overlay" hidden>
      <h2 class="overlay-title"></h2>
      <p class="overlay-score"></p>
      <p class="overlay-best"></p>
      <button type="button" class="btn btn-primary"></button>
      <button type="button" class="btn btn-quiet">Menu</button>
    </div>`;
  root.replaceChildren(screen);

  const canvas = screen.querySelector<HTMLCanvasElement>(".host-canvas")!;
  const ctx = canvas.getContext("2d")!;
  const scoreEl = screen.querySelector<HTMLElement>(".hud-score")!;
  const overlay = screen.querySelector<HTMLElement>(".overlay")!;
  const titleEl = screen.querySelector<HTMLElement>(".overlay-title")!;
  const overScoreEl = screen.querySelector<HTMLElement>(".overlay-score")!;
  const bestEl = screen.querySelector<HTMLElement>(".overlay-best")!;
  const primaryBtn = screen.querySelector<HTMLButtonElement>(".btn-primary")!;
  const menuBtn = screen.querySelector<HTMLButtonElement>(".btn-quiet")!;
  const pauseBtn = screen.querySelector<HTMLButtonElement>(".hud-pause")!;

  let state: State = "playing";
  let score = 0;
  let width = 0;
  let height = 0;
  let instance: GameInstance;
  let frame = 0;
  let last = 0;
  let destroyed = false;
  let overlayShownAt = 0;

  function fit(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function startRun(): void {
    fit();
    score = 0;
    scoreEl.textContent = "0";
    overlay.hidden = true;
    state = "playing";
    instance = game.create({
      width,
      height,
      setScore(value) {
        score = value;
        scoreEl.textContent = String(value);
      },
      end: finish,
      buzz,
    });
    last = performance.now();
  }

  function showOverlay(title: string, action: string): void {
    titleEl.textContent = title;
    primaryBtn.textContent = action;
    overScoreEl.textContent = `Score ${score}`;
    overlay.hidden = false;
    overlayShownAt = performance.now();
  }

  // The tap that ends a run must not also press a button on the screen that
  // appears under the finger, so overlay buttons ignore taps for a moment.
  function guarded(action: () => void): () => void {
    return () => {
      if (performance.now() - overlayShownAt > 350) action();
    };
  }

  function finish(): void {
    if (state !== "playing") return;
    state = "over";
    buzz("heavy");
    const isBest = submitScore(game.id, score);
    showOverlay("Game over", "Play again");
    bestEl.textContent = isBest ? "New best!" : `Best ${getBest(game.id)}`;
  }

  function pause(): void {
    if (state !== "playing") return;
    state = "paused";
    showOverlay("Paused", "Resume");
    bestEl.textContent = `Best ${getBest(game.id)}`;
  }

  function resume(): void {
    overlay.hidden = true;
    state = "playing";
    last = performance.now();
  }

  function loop(now: number): void {
    if (destroyed) return;
    frame = requestAnimationFrame(loop);
    // Clamp so a long stall never turns into one huge step.
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (state === "playing") instance.update(dt);
    instance.render(ctx);
  }

  function point(event: PointerEvent): [number, number] {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (state === "playing") instance.pointerDown?.(...point(event));
  });
  canvas.addEventListener("pointermove", (event) => {
    if (state === "playing") instance.pointerMove?.(...point(event));
  });
  canvas.addEventListener("pointerup", (event) => {
    if (state === "playing") instance.pointerUp?.(...point(event));
  });

  pauseBtn.addEventListener("click", pause);
  primaryBtn.addEventListener(
    "click",
    guarded(() => (state === "paused" ? resume() : startRun())),
  );
  menuBtn.addEventListener("click", guarded(onExit));

  const onVisibility = () => {
    if (document.hidden) pause();
  };
  // A resize mid-run would change the playfield under the game, so pause and
  // let the next run pick up the new size.
  const onResize = () => {
    pause();
    fit();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("resize", onResize);

  startRun();
  frame = requestAnimationFrame(loop);

  return {
    back() {
      if (state === "playing") pause();
      else onExit();
    },
    pause,
    destroy() {
      destroyed = true;
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", onResize);
    },
  };
}
