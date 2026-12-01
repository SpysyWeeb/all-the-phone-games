import { el } from "./dom";
import { buzz } from "./feedback";
import { getBest, submitScore } from "./storage";
import { bestKey, type Choice, type GameDef, type GameInstance } from "./types";

// picking: choosing a mode before a run. choosing: answering a mid-run question.
type State = "picking" | "playing" | "choosing" | "paused" | "over";

export interface Host {
  /** Handles the Android back button: pause first, then leave. */
  back(): void;
  /** Pause if a run is in progress (app sent to background). */
  pause(): void;
  destroy(): void;
}

/** Runs one game full-screen: canvas, loop, HUD, and the screens around a run. */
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
      <button type="button" class="btn btn-quiet btn-mode" hidden>Change mode</button>
      <button type="button" class="btn btn-quiet btn-menu">Menu</button>
    </div>
    <div class="overlay picker" hidden>
      <h2 class="overlay-title picker-title"></h2>
      <div class="picker-list"></div>
      <button type="button" class="btn btn-quiet picker-menu">Menu</button>
    </div>`;
  root.replaceChildren(screen);

  const canvas = screen.querySelector<HTMLCanvasElement>(".host-canvas")!;
  const ctx = canvas.getContext("2d")!;
  const scoreEl = screen.querySelector<HTMLElement>(".hud-score")!;
  const overlay = screen.querySelector<HTMLElement>(".overlay")!;
  const titleEl = overlay.querySelector<HTMLElement>(".overlay-title")!;
  const overScoreEl = screen.querySelector<HTMLElement>(".overlay-score")!;
  const bestEl = screen.querySelector<HTMLElement>(".overlay-best")!;
  const primaryBtn = screen.querySelector<HTMLButtonElement>(".btn-primary")!;
  const modeBtn = screen.querySelector<HTMLButtonElement>(".btn-mode")!;
  const menuBtn = screen.querySelector<HTMLButtonElement>(".btn-menu")!;
  const pauseBtn = screen.querySelector<HTMLButtonElement>(".hud-pause")!;
  const picker = screen.querySelector<HTMLElement>(".picker")!;
  const pickerTitle = screen.querySelector<HTMLElement>(".picker-title")!;
  const pickerList = screen.querySelector<HTMLElement>(".picker-list")!;
  const pickerMenu = screen.querySelector<HTMLButtonElement>(".picker-menu")!;

  let state: State = "picking";
  let mode: string | undefined;
  let score = 0;
  let width = 0;
  let height = 0;
  let instance: GameInstance | null = null;
  let frame = 0;
  let last = 0;
  let destroyed = false;
  let overlayShownAt = 0;
  let touching = false;
  let lastPoint: [number, number] = [0, 0];

  // When play is interrupted (pause, a question, game over) the finger may
  // still be down, and the game will not see it lift. End the touch for it.
  function releaseTouch(): void {
    if (!touching) return;
    touching = false;
    instance?.pointerUp?.(...lastPoint);
  }

  function fit(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // The tap that ends a run (or wins an upgrade) must not also press a button
  // on the screen that appears under the finger, so buttons on a screen that
  // has just appeared ignore taps for a moment.
  function guarded(action: () => void): () => void {
    return () => {
      if (performance.now() - overlayShownAt > 350) action();
    };
  }

  /** Shows the picker screen with one large button per option. */
  function showPicker(title: string, options: Choice[], withMenu: boolean, onPick: (index: number) => void): void {
    pickerTitle.textContent = title;
    pickerList.replaceChildren(
      ...options.map((option, index) => {
        const button = el("button", "pick");
        button.type = "button";
        button.append(el("span", "pick-title", option.title), el("span", "pick-detail", option.detail));
        button.addEventListener(
          "click",
          guarded(() => {
            picker.hidden = true;
            onPick(index);
          }),
        );
        return button;
      }),
    );
    pickerMenu.hidden = !withMenu;
    overlay.hidden = true;
    picker.hidden = false;
    overlayShownAt = performance.now();
  }

  function pickMode(): void {
    const modes = game.modes!;
    state = "picking";
    instance = null;
    scoreEl.textContent = "";
    showPicker(
      game.name,
      modes.map((item) => {
        const best = getBest(bestKey(game, item.id));
        return { title: item.name, detail: best > 0 ? `${item.tagline} Best ${best}.` : item.tagline };
      }),
      true,
      (index) => {
        mode = modes[index]!.id;
        startRun();
      },
    );
  }

  function startRun(): void {
    fit();
    score = 0;
    scoreEl.textContent = "0";
    overlay.hidden = true;
    picker.hidden = true;
    state = "playing";
    instance = game.create(
      {
        width,
        height,
        setScore(value) {
          score = value;
          scoreEl.textContent = String(value);
        },
        end: finish,
        buzz,
        choose(prompt, choices) {
          return new Promise((resolve) => {
            releaseTouch();
            state = "choosing";
            showPicker(prompt, choices, false, (index) => {
              state = "playing";
              last = performance.now();
              resolve(index);
            });
          });
        },
      },
      mode,
    );
    last = performance.now();
  }

  function showOverlay(title: string, action: string): void {
    titleEl.textContent = title;
    primaryBtn.textContent = action;
    overScoreEl.textContent = `Score ${score}`;
    modeBtn.hidden = !(game.modes && state === "over");
    overlay.hidden = false;
    overlayShownAt = performance.now();
  }

  function finish(): void {
    if (state !== "playing") return;
    releaseTouch();
    state = "over";
    buzz("heavy");
    const key = bestKey(game, mode);
    const isBest = submitScore(key, score);
    showOverlay("Game over", "Play again");
    bestEl.textContent = isBest ? "New best!" : `Best ${getBest(key)}`;
  }

  function pause(): void {
    if (state !== "playing") return;
    releaseTouch();
    state = "paused";
    showOverlay("Paused", "Resume");
    bestEl.textContent = `Best ${getBest(bestKey(game, mode))}`;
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
    if (!instance) {
      ctx.fillStyle = "#12141c";
      ctx.fillRect(0, 0, width, height);
      return;
    }
    if (state === "playing") instance.update(dt);
    instance.render(ctx);
  }

  function point(event: PointerEvent): [number, number] {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (state !== "playing") return;
    touching = true;
    lastPoint = point(event);
    instance?.pointerDown?.(...lastPoint);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (state !== "playing" || !touching) return;
    lastPoint = point(event);
    instance?.pointerMove?.(...lastPoint);
  });
  const onLift = (event: PointerEvent) => {
    if (state !== "playing" || !touching) return;
    touching = false;
    lastPoint = point(event);
    instance?.pointerUp?.(...lastPoint);
  };
  canvas.addEventListener("pointerup", onLift);
  canvas.addEventListener("pointercancel", onLift);

  pauseBtn.addEventListener("click", pause);
  primaryBtn.addEventListener(
    "click",
    guarded(() => (state === "paused" ? resume() : startRun())),
  );
  modeBtn.addEventListener("click", guarded(pickMode));
  menuBtn.addEventListener("click", guarded(onExit));
  pickerMenu.addEventListener("click", guarded(onExit));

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

  fit();
  if (game.modes) pickMode();
  else startRun();
  frame = requestAnimationFrame(loop);

  return {
    back() {
      if (state === "playing") pause();
      // A mid-run question has to be answered; back does nothing there.
      else if (state !== "choosing") onExit();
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
