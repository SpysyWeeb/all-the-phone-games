// Shared pieces for the headless game tests in this folder.
//
// A test creates a game through its exported `create` function with the
// environment from `session()`, steps it with a fixed time step, feeds it
// scripted touches, and checks what happened. Everything is driven by a
// seeded random source, so a failing run can be replayed exactly.
//
// Files directly in tests/ are run by `npm test`; this folder is for helpers.

import type { GameEnv } from "../../src/shell/types.ts";

declare const process: { argv: string[]; exitCode?: number };

/** The time step every test uses: one frame at 60 fps. */
export const STEP = 1 / 60;

/** True when the test was run with `--report`, to print numbers while tuning. */
export const report = process.argv.includes("--report");

/** A repeatable random source: the same seed always gives the same numbers. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A canvas context that accepts every call and draws nothing. */
export const stubContext = new Proxy(
  {},
  { get: () => () => ({ addColorStop() {} }), set: () => true },
) as unknown as CanvasRenderingContext2D;

/** One headless run's surroundings: the environment to hand the game, and what the game reported back. */
export interface Session {
  env: GameEnv;
  /** The last score the game set. */
  score: number;
  /** The last game-over note the game set. */
  note: string;
  /** True once the game has ended the run. */
  ended: boolean;
  /** How many mid-run questions the game has asked. */
  questions: number;
  /** Buzzes the game asked for, by kind. */
  buzzes: { light: number; heavy: number };
  /**
   * Call after `update` when the game may have asked a question, and await it:
   * it lets the game's answer handler run before the next step.
   */
  settle(): Promise<void>;
  /**
   * The seeded source (seed + 9999) the session answers questions from. A
   * scripted player that needs randomness shares it, so its draws and the
   * answers come from one sequence.
   */
  answerRandom: () => number;
  /** Every value the game kept with `env.save`, oldest first. */
  saves: unknown[];
  /** Every best the game recorded with `env.submitBest`, oldest first. */
  bests: number[];
}

/**
 * Makes the environment for one headless run.
 * `answer` picks an option when the game asks a question; by default a
 * seeded random one.
 */
export function session(
  seed: number,
  options: {
    width?: number;
    height?: number;
    answer?: (choices: number, random: () => number) => number;
    /** What `env.saved` holds at the start of the run (default null). */
    saved?: unknown;
    /** What `env.best` holds at the start of the run (default 0). */
    best?: number;
  } = {},
): Session {
  const random = seeded(seed);
  const answerRandom = seeded(seed + 9999);
  let pending = false;
  const run: Session = {
    score: 0,
    note: "",
    ended: false,
    questions: 0,
    buzzes: { light: 0, heavy: 0 },
    env: {
      width: options.width ?? 390,
      height: options.height ?? 844,
      random,
      setScore: (value) => {
        run.score = value;
      },
      setNote: (text) => {
        run.note = text;
      },
      end: () => {
        run.ended = true;
      },
      buzz: (kind) => {
        run.buzzes[kind] += 1;
      },
      choose: (_prompt, choices) => {
        run.questions += 1;
        pending = true;
        const pick = options.answer ?? ((count, source) => Math.floor(source() * count));
        return Promise.resolve(pick(choices.length, answerRandom));
      },
      saved: options.saved === undefined ? null : options.saved,
      save: (value) => {
        run.saves.push(value);
      },
      best: options.best ?? 0,
      submitBest: (value) => {
        run.bests.push(value);
      },
    },
    async settle() {
      if (!pending) return;
      pending = false;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    answerRandom,
    saves: [],
    bests: [],
  };
  return run;
}

/** How one scripted run ended. */
export interface ScriptedResult {
  seconds: number;
  score: number;
  note: string;
}

/** A scripted player: given what it can see, where it wants its finger (or null to lift). */
export type FingerPolicy<View> = (view: View, random: () => number) => number | null;

/** A game run that a scripted player can watch through `peek`. */
export interface Peekable<View> {
  update(dt: number): void;
  render(ctx: CanvasRenderingContext2D): void;
  pointerDown?(x: number, y: number): void;
  pointerMove?(x: number, y: number): void;
  pointerUp?(x: number, y: number): void;
  peek(): View;
}

/** How a scripted player plays: seconds between decisions, finger speed in px/s, and the longest run. */
export interface FingerOptions {
  reaction: number;
  speed: number;
  limit: number;
}

/**
 * Plays one run from `seed` with a scripted finger that only moves sideways
 * (at y = 0). Every `reaction` seconds the policy picks where the finger
 * should be; the finger then moves there at most `speed` px/s. A new touch
 * starts at the middle of the screen. The run stops when the game ends or at
 * `limit` seconds, and is then drawn once, since drawing must not throw at
 * any point a run can end in.
 */
export async function playScripted<View>(
  create: (env: GameEnv) => Peekable<View>,
  policy: FingerPolicy<View>,
  seed: number,
  options: FingerOptions,
): Promise<ScriptedResult> {
  const run = session(seed);
  const game = create(run.env);
  const width = run.env.width;
  let seconds = 0;
  let finger: number | null = null;
  let wanted: number | null = null;
  let decideIn = 0;
  while (!run.ended && seconds < options.limit) {
    decideIn -= STEP;
    if (decideIn <= 0) {
      decideIn = options.reaction;
      wanted = policy(game.peek(), run.answerRandom);
    }
    if (wanted === null) {
      if (finger !== null) game.pointerUp?.(finger, 0);
      finger = null;
    } else if (finger === null) {
      finger = width / 2;
      game.pointerDown?.(finger, 0);
    } else {
      const move = Math.max(-options.speed * STEP, Math.min(options.speed * STEP, wanted - finger));
      finger += move;
      game.pointerMove?.(finger, 0);
    }
    game.update(STEP);
    seconds += STEP;
    await run.settle();
  }
  game.render(stubContext);
  return { seconds, score: run.score, note: run.note };
}

/**
 * Plays `runs` scripted runs from seeds 1..runs and, with `--report`, prints
 * one line: median seconds (lowest-highest), median score, and the first
 * run's note. Returns the time spread and the median score.
 */
export async function measureScripted<View>(
  label: string,
  create: (env: GameEnv) => Peekable<View>,
  policy: FingerPolicy<View>,
  options: FingerOptions,
  runs: number,
): Promise<{ median: number; low: number; high: number; score: number }> {
  const results: ScriptedResult[] = [];
  for (let seed = 1; seed <= runs; seed++) results.push(await playScripted(create, policy, seed, options));
  const times = spread(results.map((result) => result.seconds));
  const score = spread(results.map((result) => result.score)).median;
  if (report) {
    console.log(
      `${label.padEnd(28)} ${times.median.toFixed(0).padStart(4)}s (${times.low.toFixed(0)}-${times.high.toFixed(0)})  score ${score}  e.g. ${results[0]!.note}`,
    );
  }
  return { ...times, score };
}

/** The middle, lowest and highest of a list of numbers. */
export function spread(values: number[]): { median: number; low: number; high: number } {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: sorted[Math.floor(sorted.length / 2)]!, low: sorted[0]!, high: sorted[sorted.length - 1]! };
}

/**
 * Collects failed expectations and reports them together at the end, so one
 * run of a test shows everything that is wrong.
 */
export function checker(name: string): {
  between(label: string, value: number, low: number, high: number): void;
  require(label: string, ok: boolean): void;
  finish(passed?: string): void;
} {
  const failures: string[] = [];
  return {
    between(label, value, low, high) {
      if (!(value >= low && value <= high)) failures.push(`${label}: ${Number(value.toFixed(2))} is outside ${low}..${high}`);
    },
    require(label, ok) {
      if (!ok) failures.push(label);
    },
    finish(passed) {
      if (failures.length > 0) {
        console.error(`${name} failed:\n- ` + failures.join("\n- "));
        process.exitCode = 1;
      } else {
        console.log(passed ?? `${name} passed.`);
      }
    },
  };
}
