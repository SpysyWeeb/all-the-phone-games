/** One option offered to the player mid-run, such as an upgrade. */
export interface Choice {
  title: string;
  detail: string;
}

/** What the shell gives a running game. Sizes are in CSS pixels. */
export interface GameEnv {
  width: number;
  height: number;
  /**
   * A random number in [0, 1). Games use this instead of Math.random so a run
   * can be replayed from a seed in tests.
   */
  random(): number;
  /** Update the score shown in the HUD. */
  setScore(score: number): void;
  /** A short extra line for the pause and game-over screens, e.g. "Survived 1:42". */
  setNote(text: string): void;
  /** End the run; the shell shows the game-over screen and saves the best score. */
  end(): void;
  /** Vibrate, if the player has vibration turned on. */
  buzz(kind: "light" | "heavy"): void;
  /**
   * Freeze the game and ask the player to pick one option. Resolves with the
   * index picked; `update` is not called while the question is open. Only one
   * question can be open at a time, and only during play.
   */
  choose(prompt: string, choices: Choice[]): Promise<number>;
  /**
   * What this game last kept with `save`, read once when the run starts; null
   * when nothing was kept or it cannot be read. It may come from an older
   * version of the game, so check its shape before trusting it.
   */
  saved: unknown;
  /**
   * Keep one small JSON value for this game on the device, replacing the last
   * one. Never throws; if storage is unavailable nothing is kept.
   */
  save(value: unknown): void;
  /** This game's saved best when the run started (0 if none). */
  best: number;
  /**
   * Record a best without ending the run, by the same rule as at game over:
   * it is kept only if it beats the saved best.
   */
  submitBest(score: number): void;
}

/** One run of a game. The shell owns the loop, the canvas and pausing. */
export interface GameInstance {
  update(dt: number): void;
  render(ctx: CanvasRenderingContext2D): void;
  pointerDown?(x: number, y: number): void;
  pointerMove?(x: number, y: number): void;
  /** The finger was lifted on purpose. */
  pointerUp?(x: number, y: number): void;
  /**
   * The touch ended without the player lifting it deliberately (the game was
   * paused, a question opened, the system took the touch). Games for which a
   * lift means something, such as a tap, implement this to drop the gesture.
   * Without it the shell calls `pointerUp` instead.
   */
  pointerCancel?(): void;
}

/**
 * What a game's `preview` script can do to stage the picture shown on its
 * menu tile: let time pass and move one finger, in the game's own coordinates.
 */
export interface PreviewPlayer {
  width: number;
  height: number;
  /** Let the game run for this many seconds. */
  wait(seconds: number): void;
  down(x: number, y: number): void;
  move(x: number, y: number): void;
  up(): void;
}

export interface GameDef {
  /** Also the key the best score is saved under, so it must never change. */
  id: string;
  name: string;
  tagline: string;
  /** Accent colour for the menu card. */
  color: string;
  /** What the score counts, for the pause and game-over screens. Defaults to "Score". */
  scoreLabel?: string;
  /** Called for every new run, including retries. */
  create(env: GameEnv): GameInstance;
  /**
   * Plays the opening of a run to reach a moment worth showing on the menu
   * tile. The shell runs it off screen against a fresh instance with a fixed
   * seed, then draws one frame. Without it the tile shows the game after
   * three idle seconds.
   */
  preview?(player: PreviewPlayer): void;
}
