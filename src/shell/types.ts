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
}

/** One run of a game. The shell owns the loop, the canvas and pausing. */
export interface GameInstance {
  update(dt: number): void;
  render(ctx: CanvasRenderingContext2D): void;
  pointerDown?(x: number, y: number): void;
  pointerMove?(x: number, y: number): void;
  pointerUp?(x: number, y: number): void;
}

export interface GameDef {
  id: string;
  name: string;
  tagline: string;
  /** Accent colour for the menu card. */
  color: string;
  /** Called for every new run, including retries. */
  create(env: GameEnv): GameInstance;
}
