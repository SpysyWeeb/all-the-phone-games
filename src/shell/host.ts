import { el } from "./dom";
import { buzz } from "./feedback";
import { getBest, getSave, putSave, submitScore } from "./storage";
import type { Choice, GameDef, GameInstance } from "./types";

// choosing: answering a mid-run question from the game.
type State = "playing" | "choosing" | "paused" | "over";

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
      <p class="overlay-note"></p>
      <p class="overlay-best"></p>
      <button type="button" class="btn btn-primary"></button>
      <button type="button" class="btn btn-quiet btn-menu">Menu</button>
    </div>
    <div class="overlay picker" hidden>
      <h2 class="overlay-title picker-title"></h2>
      <div class="picker-list"></div>
    </div>`;
  root.replaceChildren(screen);

  const canvas = screen.querySelector<HTMLCanvasElement>(".host-canvas")!;
  const ctx = canvas.getContext("2d")!;
  const scoreEl = screen.querySelector<HTMLElement>(".hud-score")!;
  const overlay = screen.querySelector<HTMLElement>(".overlay")!;
  const titleEl = overlay.querySelector<HTMLElement>(".overlay-title")!;
  const overScoreEl = screen.querySelector<HTMLElement>(".overlay-score")!;
  const noteEl = screen.querySelector<HTMLElement>(".overlay-note")!;
  const bestEl = screen.querySelector<HTMLElement>(".overlay-best")!;
  const primaryBtn = screen.querySelector<HTMLButtonElement>(".btn-primary")!;
  const menuBtn = screen.querySelector<HTMLButtonElement>(".btn-menu")!;
  const pauseBtn = screen.querySelector<HTMLButtonElement>(".hud-pause")!;
  const picker = screen.querySelector<HTMLElement>(".picker")!;
  const pickerTitle = screen.querySelector<HTMLElement>(".picker-title")!;
  const pickerList = screen.querySelector<HTMLElement>(".picker-list")!;

  const scoreLabel = game.scoreLabel ?? "Score";

  let state: State = "playing";
  let score = 0;
  let note = "";
  let width = 0;
  let height = 0;
  let instance: GameInstance | null = null;
  let frame = 0;
  let last = 0;
  let destroyed = false;
  let overlayShownAt = 0;
  /** The one finger the game is following; other fingers are ignored. */
  let activePointer: number | null = null;
  /** The frozen picture needs drawing once; nothing is redrawn while not playing. */
  let dirty = true;
  /** The screen changed size mid-run, so this run's layout no longer fits. */
  let stale = false;

  function setState(next: State): void {
    state = next;
    screen.dataset.state = next;
    dirty = true;
  }

  // When play is interrupted (pause, a question, game over) the finger may
  // still be down, and the game will not see it lift. End the touch for it,
  // as a cancel so a game does not mistake it for a deliberate tap.
  function releaseTouch(): void {
    if (activePointer === null) return;
    try {
      canvas.releasePointerCapture(activePointer);
    } catch {
      // The pointer is already gone.
    }
    activePointer = null;
    cancelTouch();
  }

  function cancelTouch(): void {
    if (instance?.pointerCancel) instance.pointerCancel();
    else instance?.pointerUp?.(...lastPoint);
  }

  let lastPoint: [number, number] = [0, 0];

  function fit(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    dirty = true;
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
  function showPicker(title: string, options: Choice[], onPick: (index: number) => void): void {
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
    overlay.hidden = true;
    picker.hidden = false;
    overlayShownAt = performance.now();
  }

  function startRun(): void {
    fit();
    stale = false;
    score = 0;
    note = "";
    scoreEl.textContent = "0";
    overlay.hidden = true;
    picker.hidden = true;
    setState("playing");
    instance = game.create({
      width,
      height,
      random: Math.random,
      setScore(value) {
        score = value;
        scoreEl.textContent = String(value);
      },
      setNote(text) {
        note = text;
      },
      end: finish,
      buzz,
      choose(prompt, choices) {
        // A question outside play, or while one is already open, is never
        // answered rather than corrupting the screen that is showing.
        if (state !== "playing") return new Promise(() => {});
        return new Promise((resolve) => {
          releaseTouch();
          setState("choosing");
          showPicker(prompt, choices, (index) => {
            setState("playing");
            last = performance.now();
            resolve(index);
            if (stale) pause();
          });
        });
      },
      saved: getSave(game.id),
      save: (value) => putSave(game.id, value),
      best: getBest(game.id),
      submitBest: (value) => {
        submitScore(game.id, value);
      },
    });
    last = performance.now();
  }

  function showOverlay(title: string, action: string): void {
    titleEl.textContent = title;
    primaryBtn.textContent = action;
    overScoreEl.textContent = `${scoreLabel} ${score}`;
    noteEl.textContent = note;
    noteEl.hidden = note === "";
    overlay.hidden = false;
    overlayShownAt = performance.now();
  }

  function finish(): void {
    if (state !== "playing") return;
    releaseTouch();
    setState("over");
    buzz("heavy");
    const isBest = submitScore(game.id, score);
    showOverlay("Game over", "Play again");
    const best = getBest(game.id);
    bestEl.textContent = isBest ? "New best!" : best > 0 ? `Best ${best}` : "";
  }

  function pause(): void {
    if (state !== "playing") return;
    releaseTouch();
    setState("paused");
    showPausedOverlay();
  }

  function showPausedOverlay(): void {
    if (stale) {
      // The run was laid out for the old size and cannot carry on.
      showOverlay("Screen size changed", "Restart");
      bestEl.textContent = "This run can't continue at the new size.";
    } else {
      showOverlay("Paused", "Resume");
      const best = getBest(game.id);
      bestEl.textContent = best > 0 ? `Best ${best}` : "";
    }
  }

  function resume(): void {
    overlay.hidden = true;
    setState("playing");
    last = performance.now();
  }

  function loop(now: number): void {
    if (destroyed) return;
    frame = requestAnimationFrame(loop);
    // Clamp so a long stall never turns into one huge step.
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    if (!instance) return;
    if (state === "playing") {
      instance.update(dt);
      instance.render(ctx);
    } else if (dirty) {
      // Frozen behind a screen: draw once, then leave the canvas alone.
      instance.render(ctx);
      dirty = false;
    }
  }

  function point(event: PointerEvent): [number, number] {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (state !== "playing" || activePointer !== null) return;
    activePointer = event.pointerId;
    try {
      // Keep receiving this finger even if it slides off the canvas.
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // Capture is a nicety; the touch still works without it.
    }
    lastPoint = point(event);
    instance?.pointerDown?.(...lastPoint);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (state !== "playing" || event.pointerId !== activePointer) return;
    lastPoint = point(event);
    instance?.pointerMove?.(...lastPoint);
  });
  canvas.addEventListener("pointerup", (event) => {
    if (event.pointerId !== activePointer) return;
    activePointer = null;
    if (state !== "playing") return;
    lastPoint = point(event);
    instance?.pointerUp?.(...lastPoint);
  });
  canvas.addEventListener("pointercancel", (event) => {
    if (event.pointerId !== activePointer) return;
    activePointer = null;
    if (state === "playing") cancelTouch();
  });

  pauseBtn.addEventListener("click", pause);
  primaryBtn.addEventListener(
    "click",
    guarded(() => (state === "paused" && !stale ? resume() : startRun())),
  );
  menuBtn.addEventListener("click", guarded(onExit));

  const onVisibility = () => {
    if (document.hidden) pause();
  };
  // A game lays itself out once, for the size it started at. If the screen
  // changes size mid-run (split-screen, a foldable), the run is paused and can
  // only be restarted at the new size.
  const onResize = () => {
    const changed = Math.abs(canvas.clientWidth - width) > 1 || Math.abs(canvas.clientHeight - height) > 1;
    if (!changed) return;
    if (state === "over") {
      fit();
      return;
    }
    stale = true;
    pause();
    if (state === "paused") showPausedOverlay();
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("resize", onResize);

  startRun();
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
