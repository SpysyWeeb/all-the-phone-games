/** One option offered to the player mid-run, such as an upgrade. */
export interface Choice {
  title: string;
  detail: string;
}

/** What the shell gives a running game. Sizes are in CSS pixels. */
export interface GameEnv {
  width: number;
  height: number;
  /** Update the score shown in the HUD. */
  setScore(score: number): void;
  /** End the run; the shell shows the game-over screen and saves the best score. */
  end(): void;
  /** Vibrate, if the player has vibration turned on. */
  buzz(kind: "light" | "heavy"): void;
  /**
   * Freeze the game and ask the player to pick one option. Resolves with the
   * index picked; `update` is not called while the question is open.
   */
  choose(prompt: string, choices: Choice[]): Promise<number>;
}

/** One run of a game. The shell owns the loop, the canvas and pausing. */
export interface GameInstance {
  update(dt: number): void;
  render(ctx: CanvasRenderingContext2D): void;
  pointerDown?(x: number, y: number): void;
  pointerMove?(x: number, y: number): void;
  pointerUp?(x: number, y: number): void;
}

/** A way of playing a game, picked before each run. Best scores are kept per mode. */
export interface GameMode {
  id: string;
  name: string;
  tagline: string;
}

export interface GameDef {
  id: string;
  name: string;
  tagline: string;
  /** Accent colour for the menu card. */
  color: string;
  /** If set, the shell asks which mode to play before a run starts. */
  modes?: GameMode[];
  /** Called for every new run, including retries. `mode` is set when the game has modes. */
  create(env: GameEnv, mode?: string): GameInstance;
}

/** Where a game's best score is stored: per mode when it has modes. */
export function bestKey(game: GameDef, mode?: string): string {
  return mode ? `${game.id}:${mode}` : game.id;
}
