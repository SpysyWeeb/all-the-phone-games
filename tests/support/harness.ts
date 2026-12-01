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
}

/**
 * Makes the environment for one headless run.
 * `answer` picks an option when the game asks a question; by default a
 * seeded random one.
 */
export function session(
  seed: number,
  options: { width?: number; height?: number; answer?: (choices: number, random: () => number) => number } = {},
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
    },
    async settle() {
      if (!pending) return;
      pending = false;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
  return run;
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
