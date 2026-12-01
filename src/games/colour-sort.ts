import type { GameDef, GameEnv, GameInstance } from "../shell/types";
import {
  MAX_CAP,
  MAX_COLUMNS,
  applyMove,
  boardFingerprint,
  boardText,
  canLift,
  copyBoard,
  hasUsefulMove,
  isFinished,
  isSolved,
  moveAmount,
  newBoard,
  parseBoard,
  sameBoard,
  topColour,
  topRun,
} from "./colour-sort-rules.ts";
import type { Board } from "./colour-sort-rules.ts";
import { MOVE_BASE, Search } from "./colour-sort-search.ts";
import { GEN_VERSION, LevelJob, Workshop, fallbackLevel, shapeFor } from "./colour-sort-levels.ts";
import type { Level, Shape } from "./colour-sort-levels.ts";
import {
  BAR_BOTTOM,
  BAR_H,
  COLOURS,
  GAP,
  HEAD,
  LIFT,
  MARKS,
  PAD,
  SIDE,
  addMark,
  layoutFor,
  strokedMark,
} from "./colour-sort-look.ts";
import type { Layout } from "./colour-sort-look.ts";

// Unmix: columns hold stacked bands of colour. Tap a column and its top band
// lifts; dashed outlines show every place it can land and how much of it would
// fit; tap one and the band hops across. A column full of one colour seals
// into one block and is done. Fill every column with one colour (or leave it
// empty) and the level is solved. There is no timer and no way to lose: Undo
// is free, Restart can itself be undone, and when the board can no longer be
// finished the game says so and Undo becomes Rewind, back to the last
// position that still could be.
//
// Levels are endless and made on the phone from the level number alone
// (colour-sort-levels.ts). The corner number is the level being played; the
// saved best is the highest level solved. The level and the whole undo
// history are kept after every change, so leaving costs nothing.
//
// The board in play changes at the instant of a move; motion is only a
// picture of it, so input is never blocked and a fast tap is never dropped.

// ---------------------------------------------------------------- timing, in seconds of game time

/** A chosen band rises over this long. */
const LIFT_TIME = 0.09;
/** A move's hop (up, across, down). */
const MOVE_TIME = 0.24;
/** An undone move's hop back. */
const UNDO_TIME = 0.16;
/** A hop's three legs as fractions of its time: up until UP_END, across until DOWN_START, then down. */
const UP_END = 0.25;
const DOWN_START = 0.7;
/** A column sealing: its pop and fading ring. */
const SEAL_TIME = 0.45;
/** A dead tap's shake. */
const SHAKE_TIME = 0.16;
/** Units dropping in at a level's start, a Restart or an undone Restart: per column, and the delay between columns. */
const DEAL_TIME = 0.28;
const DEAL_STAGGER = 0.03;
/** Rewind re-deals from this share of the way in (a shorter drop). */
const REWIND_DEAL_FROM = 0.5;
/** The solved wave: when it starts, the delay between columns, and each column's hop. */
const WAVE_START = 0.3;
const WAVE_STAGGER = 0.05;
const WAVE_TIME = 0.32;
/** The solved line and the Next button appear this long after the solving move. */
const NEXT_SHOW = 0.5;
/** Next ignores taps for this long after it appears, like the shell's own screens (350 ms). */
const NEXT_GUARD = 0.35;
/** "Shuffling…" shows only if making a level takes longer than this. */
const SHUFFLE_TEXT_AFTER = 0.3;
/** A hint line's middle sits this far below the lowest column (never lower than the message line). */
const HINT_BELOW = 36;

// ---------------------------------------------------------------- touch

/** A finger that travels further than this (px, Manhattan) is a drag, not a tap. */
const DRAG = 12;
/** A touch goes to the nearest column whose slot and head room are within this (px, Manhattan), so gaps are not dead. */
const COLUMN_REACH = GAP / 2 + 8;
/** Buttons take touches this far above and below them, and this far either side (px). */
const BUTTON_SLOP_Y = 6;
const BUTTON_SLOP_X = 4;

// ---------------------------------------------------------------- rules of the screen

/**
 * Moves made after the move that entered a dead end before the game says the
 * board can no longer be finished (when no useful move is left it says so at
 * once). Raise it if the message comes too soon; lower it if too late.
 */
export const STUCK_REVEAL_MOVES = 2;
/** Undo entries kept; older ones fold into the starting point of the history. */
export const MAX_HISTORY = 1000;
/** The history entry for a Restart (a move is s * MOVE_BASE + d, at most 9 * 16 + 9). */
const RESTART_OP = 255;
/** The format of the kept value; a different one is read as level only. */
export const SAVE_VERSION = 1;
/** The highest level number (the corner and the save stay small numbers). */
export const MAX_LEVEL = 999_999;
/** Bands in the air at once; a further move lands the band in the first slot at once. */
const MAX_FLIGHTS = 6;

/** What the dead-end check knows about a position of the history. */
const UNKNOWN = 0;
const FINISHABLE = 1;
const DEAD = 2;
/** The search hit its limit: "not known dead", never announced. */
const UNDECIDED = 3;

// ---------------------------------------------------------------- work per call (units: see LevelJob)

/** Level making inside create, before the first frame. */
const CREATE_WORK = 150;
/** Level making per frame for the next level in the background, and in a pointer handler (Next). */
const GEN_WORK = 150;
/**
 * Level making per frame while the player is waiting for the level (the
 * board is not shown yet, so nothing else runs in that frame): a slice costs
 * about 0.5 ms typically and about 1 ms at worst in Node, against the 1.6 ms
 * of one frame on a phone ten times slower. Levels 8 to 10, the costliest to
 * make, take about 22 frames (under 0.4 s) instead of about 45 when they are
 * opened directly.
 */
const WAIT_WORK = 300;
/** Positions the dead-end check visits per frame. */
const DETECT_WORK = 150;
/** Positions the dead-end check may visit for one position before it gives up and says nothing. */
export const DETECT_STATES = 12000;
/** Depth limit of the dead-end check (no line of play is that long without repeating a position). */
const DETECT_DEPTH = 400;

// ---------------------------------------------------------------- look

const BG = "#12141c";
const SLOT = "#1c1f2b";
/** The quiet buttons' edge, so a dimmed button still reads as a button. */
const EDGE = "#2c3142";
const TEXT = "#f2f4f8";
const MUTED = "rgba(255,255,255,0.6)";
const ACCENT = "#4cc2ff";
const ACCENT_TEXT = "#06202e";
/** The marks' colour (opaque, at least 3:1 against every unit colour; the tests check it). */
export const INK = "#12141c";
/** The chosen band's outline. */
const OUTLINE = "#f2f4f8";
const FONT_MSG = "600 16px system-ui, sans-serif";
const FONT_BTN = "700 17px system-ui, sans-serif";
const FONT_CAPTION = "700 11px system-ui, sans-serif";
/** The caption under the shell's corner number: its right edge and baseline. */
const CAPTION_RIGHT = 13;
const CAPTION_BASELINE = 62;
/** Set in ctx.miterLimit by every full draw; a reset context (or a new canvas) reads 10. */
const SENTINEL = 9.75;
/** At rest the board is redrawn in full at least every this many frames anyway. */
const SAFETY_FRAMES = 30;
/** The dashed landing outlines. */
const DASH = [5, 4];
const NO_DASH: number[] = [];
/** The dashed outlines' width (px), and how far their colour is mixed towards white so dark colours (blue, red) read on the dark slots. */
const DASH_WIDTH = 2.5;
const DASH_LIGHTEN = 0.35;
/** Each colour mixed DASH_LIGHTEN of the way to white, as #rrggbb. */
const DASH_COLOURS: readonly string[] = COLOURS.map((hex) => {
  if (!hex) return "";
  let out = "#";
  for (let k = 1; k < 7; k += 2) {
    const v = parseInt(hex.slice(k, k + 2), 16);
    out += Math.round(v + (255 - v) * DASH_LIGHTEN).toString(16).padStart(2, "0");
  }
  return out;
});
/** Corner radii: slots and sealed blocks, bands, buttons. */
const SLOT_RADIUS = 10;
const BAND_RADIUS = 6;
const BUTTON_RADIUS = 14;
/** Seam between neighbouring blocks: a run of k units is drawn k * unit - SEAM tall. */
const SEAM = 2;
/** A unit's mark radius as a share of the smaller of its height and the column's inner width. */
const MARK_SHARE = 0.22;
/** Line width of drawn marks as a share of their radius, and its floor (px); the same for a sealed column's mark. */
const MARK_LINE_SHARE = 0.42;
const MARK_LINE_MIN = 2;
const SEAL_LINE_SHARE = 0.38;
const SEAL_LINE_MIN = 3;
/** A sealed column's large mark: radius as a share of the column's width, and of its height. */
const SEAL_MARK_W = 0.3;
const SEAL_MARK_H = 0.22;
/** A sealing column's pop (growth at its peak) and its ring (from this far out, growing by this much). */
const SEAL_POP = 0.07;
const RING_FROM = 4;
const RING_GROW = 18;
const RING_WIDTH = 3;
/** How far a dead tap shakes a column (px), and in how many half-cycles (two full cycles). */
const SHAKE_PX = 4;
const SHAKE_HALF_CYCLES = 4;
/** How high a column hops in the solved wave (px). */
const WAVE_HOP = 10;
/** A band in flight clears both columns' tops by this much (px)... */
const FLIGHT_CLEARANCE = 8;
/**
 * ...but its top never rises above this (px from the canvas top): below the
 * shell's HUD row (the pause button and the corner number end at y = 54), so a
 * tall band from the top row stays on screen and never passes under the HUD.
 */
const FLIGHT_TOP_MIN = 56;
/** Width of a button's edge (px), drawn inside the button. */
const EDGE_WIDTH = 2;
/** Label opacity of a dimmed button, and of a button being pressed. */
const DIMMED_ALPHA = 0.4;
const PRESSED_ALPHA = 0.6;
/** The Restart button's share of the row, and the gap between the two buttons. */
const RESTART_SHARE = 0.4;
const BTN_GAP = 12;

// ---------------------------------------------------------------- words

const HINT_LIFT = "Tap a column to lift its top colour";
const HINT_PLACE = "Now tap where it should go";
const HINT_GOAL = "Fill each column with one colour";
const HINT_FREE = "Undo and Restart are free";
const SHUFFLING = "Shuffling…";
const STUCK_TEXT = "No way to finish from here";
const NO_MOVES_TEXT = "No useful moves left";

type Button = "restart" | "undo" | "rewind" | "next" | "";
const LABELS: Record<Button, string> = { restart: "Restart", undo: "Undo", rewind: "Rewind", next: "Next level", "": "" };

/** "1 move", "2 moves". */
function moveWord(count: number): string {
  return count === 1 ? "move" : "moves";
}

// ---------------------------------------------------------------- saved progress

/** What is kept on the device (env.save). */
export interface Saved {
  v: number;
  /** GEN_VERSION of the level maker that made the level. */
  gen: number;
  level: number;
  /** boardFingerprint of the level's start; absent only in the value kept at a solve (empty history). */
  fp?: string;
  /** The undo history, oldest first: s * 16 + d for a move, 255 for a Restart. */
  ops: number[];
  /** The position the history starts from, when older entries were folded away (boardText). */
  base?: string;
}

/** A kept history, still to be checked against the level once it is made. */
interface KeptHistory {
  fp: string;
  ops: number[];
  base: string | null;
}

/** What the reader makes of a kept value: the level, and a history to try. */
interface Restored {
  level: number;
  /** Null when the value holds no usable history (another format or level maker, or a damaged part). */
  history: KeptHistory | null;
}

/**
 * The forgiving reader: never throws; a bad or missing optional part never
 * discards the level number; a bad entry cuts the history there. Returns null
 * when there is no usable level at all.
 */
export function readSaved(value: unknown): Restored | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    const level = v.level;
    if (typeof level !== "number" || !Number.isInteger(level) || level < 1 || level > MAX_LEVEL) return null;
    if (v.v !== SAVE_VERSION || v.gen !== GEN_VERSION || typeof v.fp !== "string" || !Array.isArray(v.ops)) {
      return { level, history: null };
    }
    const ops: number[] = [];
    const raw = v.ops as unknown[];
    for (let i = 0; i < raw.length && ops.length < MAX_HISTORY; i++) {
      const op = raw[i];
      if (typeof op !== "number" || !Number.isInteger(op) || op < 0 || op > RESTART_OP) break;
      if (op !== RESTART_OP && ((op / MOVE_BASE) | 0) >= MAX_COLUMNS) break;
      if (op !== RESTART_OP && op % MOVE_BASE >= MAX_COLUMNS) break;
      ops.push(op);
    }
    const base = typeof v.base === "string" ? v.base : null;
    if (v.base !== undefined && base === null) return { level, history: null };
    return { level, history: { fp: v.fp, ops, base } };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the game

/** What a test or a scripted player can see. Every field is a copy. */
export interface ColourSortView {
  level: number;
  /** False while the level is being made ("Shuffling…"). */
  ready: boolean;
  kind: string;
  colours: number;
  cap: number;
  columns: number;
  spare: number;
  /** boardText of the board in play ("" while not ready). */
  board: string;
  /** boardText of the level's start. */
  start: string;
  selected: number;
  /** Moves on the board since the last Restart. */
  moves: number;
  /** Undo entries kept. */
  history: number;
  solved: boolean;
  /** The stuck message is showing (Undo has become Rewind once `buttons` says so). */
  stuck: boolean;
  /** What the dead-end check knows about the position: "unknown", "finishable", "dead" or "undecided". */
  verdict: string;
  flights: number;
  message: string;
  /** The buttons showing now, left to right. */
  buttons: string[];
  /** Those of them drawn dimmed (a tap on one does nothing). */
  dimmed: string[];
  canUndo: boolean;
  canRestart: boolean;
  /** Next would act on a tap now. */
  nextActive: boolean;
  layout: { rows: number; w: number; unit: number; slotH: number; barY: number };
  /** True when the level in play is the fallback board. */
  fallback: boolean;
}

/** Options for tests only: `colourSort.create` never passes any. */
export interface ColourSortTesting {
  /** Make every step of level making throw, to prove the fallback. */
  failLevelMaking?: boolean;
  /** Replaces DETECT_STATES for this one instance, so a test can make the dead-end check give up ("undecided"). */
  detectStates?: number;
}

export type ColourSortGame = GameInstance & {
  peek(): ColourSortView;
  /** Where to tap to hit column i (centre of its slot). */
  columnPoint(i: number): [number, number];
  /** Where to tap to press a button, or null if it is not showing. */
  buttonPoint(button: Exclude<Button, "">): [number, number] | null;
  /** The bytes held by the search structures (the dead-end check and the level maker). */
  searchBytes(): number;
  /**
   * Units of work done so far: `gen` by level making (every job of this
   * game's workshop), `detect` positions visited by the dead-end check. The
   * tests read it before and after each call.
   */
  workDone(): { gen: number; detect: number };
  /** Draws the whole picture as `render` does when it draws, without touching the drawing state (tests). */
  fullDraw(ctx: CanvasRenderingContext2D): void;
  /** Units drawn by the last full draw (render's or fullDraw's), per colour number: every unit of the board exactly once. */
  drawnUnits(): number[];
};

/** A band in the air: preallocated, MAX_FLIGHTS of them. */
interface Flight {
  active: boolean;
  /** A move (true) rather than an undo: its landing can seal a column. */
  forward: boolean;
  /** The move that solved the level: it buzzed heavy already, so its seal does not buzz light. */
  solving: boolean;
  from: number;
  to: number;
  amount: number;
  colour: number;
  /** Progress 0..1, and the hop's length in seconds. */
  t: number;
  time: number;
}

/**
 * The menu-picture switch of a game: `on` makes it the menu tile (no buttons,
 * message or caption, and nothing made in the background); while it is on,
 * the game shows the preview script the level in play (`level`, null while
 * one is being made), so the script need not make the levels again.
 */
interface TileSwitch {
  on: boolean;
  level: Level | null;
}

/**
 * The menu-picture switch of the instance most recently created, so the menu
 * preview can stage its own run (see `preview`). Only this small object is
 * kept here, never the game, so a game left behind (with its search memory)
 * can be collected; it holds a level only while it is on, and the preview
 * clears it once used.
 */
let lastTile: TileSwitch | null = null;

/** Smoothstep, clamped to 0..1. */
const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);

export function createColourSort(env: GameEnv, testing: ColourSortTesting = {}): ColourSortGame {
  const { width, height } = env;
  // All the search memory, allocated once here (about 1.36 MB).
  const shop = new Workshop();
  const detector = new Search(testing.detectStates ?? DETECT_STATES, DETECT_DEPTH);

  // ------------------------------------------------------------ where to start
  const restored = readSaved(env.saved);
  // A best and no usable save: carry on after the best (the menu says "Best N").
  const best = typeof env.best === "number" && Number.isInteger(env.best) && env.best > 0 ? Math.min(env.best, MAX_LEVEL - 1) : 0;
  // A save behind the best can only come from a write that failed after a
  // solve: carry on after the best rather than replay solved levels, and drop
  // that save's history (it belongs to an older level).
  const behind = restored !== null && restored.level <= best;
  let level = restored && !behind ? restored.level : best + 1;
  let pendingHistory = restored && !behind ? restored.history : null;

  let shape: Shape = shapeFor(level);
  let layout: Layout = layoutFor(width, height, shape.columns, shape.cap);
  /** The level being waited for (null once it is in play). */
  let job: LevelJob | null = new LevelJob(shape, shop);
  /** The next level, made in the background while this one is played. */
  let ahead: LevelJob | null = null;
  let aheadLevel: Level | null = null;
  let made: Level | null = null;
  let fingerprint = "";

  const start = newBoard(MAX_COLUMNS, MAX_CAP);
  const board = newBoard(MAX_COLUMNS, MAX_CAP);
  /** The position the kept history starts from: the start, unless old entries were folded into it. */
  const base = newBoard(MAX_COLUMNS, MAX_CAP);
  const scratch = newBoard(MAX_COLUMNS, MAX_CAP);
  let ready = false;
  let baseIsStart = true;

  // Undo history: ops[0..histLen), the units each moved, and what the
  // dead-end check knows about each position 0..histLen (0 is the starting
  // point, histLen the board in play).
  const ops = new Uint8Array(MAX_HISTORY);
  const amounts = new Uint8Array(MAX_HISTORY);
  const flags = new Uint8Array(MAX_HISTORY + 1);
  let histLen = 0;
  /** The history position the dead-end check is working on, or -1. */
  let detectAt = -1;
  /** A position was found dead without a search; pick the next one to check on the next frame. */
  let recheck = false;
  /** The board in play has a useful move. */
  let useful = true;
  let movesOnBoard = 0;
  let restartable = false;

  let selected = -1;
  /** Progress of the chosen band's lift, 0..1. */
  let liftT = 1;
  let solved = false;
  /** Seconds since the solving move. */
  let solvedT = 0;
  /** Seconds since the last deal began. */
  let dealT = 0;
  /** Seconds spent waiting for the level to be made. */
  let waitT = 0;
  let firstMoveDone = false;
  const flights: Flight[] = [];
  /** The flight launched last (the solving move's hop when the level is solved). */
  let lastFlight: Flight | null = null;
  for (let i = 0; i < MAX_FLIGHTS; i++) flights.push({ active: false, forward: true, solving: false, from: 0, to: 0, amount: 0, colour: 0, t: 0, time: 1 });
  /** Units of each column still in the air on their way to it (drawn when they land). */
  const hidden = new Uint8Array(MAX_COLUMNS);
  const sealT = new Float32Array(MAX_COLUMNS).fill(1);
  const shakeT = new Float32Array(MAX_COLUMNS).fill(1);

  // Gesture.
  let downCol = -1;
  let downX = 0;
  let downY = 0;
  let dragging = false;
  let pressed: Button = "";

  // Drawing.
  /** update ran since the last render (false: a still frame behind a shell screen). */
  let live = false;
  /** Something changed since the last full draw. */
  let dirty = true;
  let sinceDraw = 0;
  /** The menu picture's switch (turned on by the preview). */
  const tile: TileSwitch = { on: false, level: null };
  lastTile = tile;
  /** Units drawn by the last full draw, per colour (tests: see drawnUnits). */
  const drawn = new Uint16Array(COLOURS.length);
  let solvedText = "";
  /** Positions the dead-end check has visited (tests: see workDone). */
  let detectUnits = 0;

  // ------------------------------------------------------------ level lifecycle

  function makerStep(j: LevelJob, budget: number): Level | null {
    if (testing.failLevelMaking) throw new Error("level making failed (forced by a test)");
    return j.step(budget);
  }

  /** One slice of the level being waited for; a failure falls back to the board that is solvable by construction. */
  function workOnCurrent(budget: number): void {
    if (!job) return;
    let done: Level | null;
    try {
      done = makerStep(job, budget);
    } catch {
      done = fallbackLevel(job.shape);
    }
    if (done) {
      job = null;
      startLevel(done);
    }
  }

  function startLevel(lv: Level): void {
    made = lv;
    shape = lv.shape;
    layout = layoutFor(width, height, shape.columns, shape.cap);
    copyBoard(lv.start, start);
    copyBoard(lv.start, base);
    copyBoard(lv.start, board);
    fingerprint = boardFingerprint(lv.start);
    baseIsStart = true;
    histLen = 0;
    flags.fill(UNKNOWN);
    flags[0] = FINISHABLE; // the level maker proved the start finishable
    detectAt = -1;
    selected = -1;
    liftT = 1;
    solved = false;
    solvedT = 0;
    dealT = 0;
    for (let k = 0; k < MAX_FLIGHTS; k++) flights[k]!.active = false;
    hidden.fill(0);
    sealT.fill(1);
    shakeT.fill(1);
    ready = true;
    if (pendingHistory) {
      restore(pendingHistory);
      pendingHistory = null;
    }
    firstMoveDone = histLen > 0 || level > 1;
    afterChange(false);
    ahead = null;
    aheadLevel = null;
    dirty = true;
  }

  /** Replays a kept history onto the level just made; anything that does not fit is dropped from that point. */
  function restore(h: KeptHistory): void {
    if (h.fp !== fingerprint) return; // the level maker changed: keep the level, drop the history
    if (h.base !== null) {
      if (!parseBoard(h.base, shape.columns, shape.cap, shape.colours, scratch)) return;
      copyBoard(scratch, base);
      copyBoard(scratch, board);
      baseIsStart = sameBoard(base, start);
      flags[0] = baseIsStart ? FINISHABLE : UNKNOWN;
    }
    for (const op of h.ops) {
      if (op === RESTART_OP) {
        if (sameBoard(board, start)) break;
        push(RESTART_OP, 0);
        copyBoard(start, board);
        flags[histLen] = FINISHABLE;
        continue;
      }
      const s = (op / MOVE_BASE) | 0;
      const d = op % MOVE_BASE;
      const amount = moveAmount(board, s, d);
      if (amount === 0) break;
      push(op, amount);
      applyMove(board, s, d, amount);
    }
    if (isSolved(board)) {
      // A kept history never ends solved; start the level afresh rather than trust it.
      copyBoard(start, base);
      copyBoard(start, board);
      baseIsStart = true;
      histLen = 0;
      flags.fill(UNKNOWN);
      flags[0] = FINISHABLE;
    }
  }

  function goNext(): void {
    level = Math.min(level + 1, MAX_LEVEL);
    env.setScore(level);
    ready = false;
    made = null;
    solved = false;
    selected = -1;
    waitT = 0;
    if (aheadLevel && aheadLevel.shape.level === level) {
      startLevel(aheadLevel);
    } else {
      job = ahead && ahead.shape.level === level ? ahead : new LevelJob(shapeFor(level), shop);
      ahead = null;
      aheadLevel = null;
      shape = job.shape;
      layout = layoutFor(width, height, shape.columns, shape.cap);
      workOnCurrent(GEN_WORK);
    }
    dirty = true;
  }

  // ------------------------------------------------------------ history

  function push(op: number, amount: number): void {
    if (histLen === MAX_HISTORY) fold();
    ops[histLen] = op;
    amounts[histLen] = amount;
    histLen++;
    flags[histLen] = UNKNOWN;
  }

  /** Folds the oldest entry into the starting point of the history. */
  function fold(): void {
    const op = ops[0]!;
    if (op === RESTART_OP) copyBoard(start, base);
    else applyMove(base, (op / MOVE_BASE) | 0, op % MOVE_BASE, amounts[0]!);
    ops.copyWithin(0, 1, histLen);
    amounts.copyWithin(0, 1, histLen);
    flags.copyWithin(0, 1, histLen + 1);
    histLen--;
    baseIsStart = sameBoard(base, start);
    if (detectAt >= 0) detectAt--;
  }

  /** The board at history position q (0 = the starting point), into `out`. */
  function boardAt(q: number, out: Board): void {
    copyBoard(base, out);
    for (let i = 0; i < q; i++) {
      const op = ops[i]!;
      if (op === RESTART_OP) copyBoard(start, out);
      else applyMove(out, (op / MOVE_BASE) | 0, op % MOVE_BASE, amounts[i]!);
    }
  }

  // ------------------------------------------------------------ actions

  /** A move by the rules; false (and nothing changes) if it is not allowed. */
  function doMove(s: number, d: number): boolean {
    const amount = moveAmount(board, s, d);
    if (amount === 0) return false;
    settle(s);
    settle(d);
    const colour = topColour(board, s);
    push(s * MOVE_BASE + d, amount);
    applyMove(board, s, d, amount);
    launch(s, d, amount, colour, MOVE_TIME, true);
    firstMoveDone = true;
    return true;
  }

  /** Back to the level's start, as a history entry; false when the board is already there. */
  function doRestart(): boolean {
    if (sameBoard(board, start)) return false;
    settleAll(true);
    push(RESTART_OP, 0);
    copyBoard(start, board);
    flags[histLen] = FINISHABLE;
    dealT = 0;
    return true;
  }

  /** Takes back the last entry. */
  function undo(animate: boolean): void {
    if (histLen === 0) return;
    const op = ops[histLen - 1]!;
    const amount = amounts[histLen - 1]!;
    histLen--;
    // Hops cut short by taking them back land quietly (no seal, no buzz).
    if (op === RESTART_OP || !animate) {
      settleAll(true);
      boardAt(histLen, board);
      if (op === RESTART_OP) dealT = 0;
      return;
    }
    const s = (op / MOVE_BASE) | 0;
    const d = op % MOVE_BASE;
    settle(s, true);
    settle(d, true);
    const colour = topColour(board, d);
    applyMove(board, d, s, amount);
    sealT[d] = 1;
    launch(d, s, amount, colour, UNDO_TIME, false);
  }

  /**
   * Back to the last position proven finishable: ordinary undos, so Undo
   * carries on from there. False (nothing changes) while that position is not
   * known yet (the button is not Rewind then).
   */
  function rewind(): boolean {
    const target = rewindTarget();
    if (target === -2) return false;
    if (target < 0) return doRestart();
    // The same as undoing entry by entry, in one step: the board is rebuilt once.
    settleAll(true);
    histLen = target;
    boardAt(histLen, board);
    dealT = DEAL_TIME * REWIND_DEAL_FROM;
    return true;
  }

  // ------------------------------------------------------------ after every change

  function afterChange(save: boolean): void {
    selected = -1;
    movesOnBoard = 0;
    for (let i = histLen - 1; i >= 0 && ops[i] !== RESTART_OP; i--) movesOnBoard++;
    restartable = !sameBoard(board, start);
    useful = hasUsefulMove(board);
    if (!solved && isSolved(board)) {
      solved = true;
      solvedT = 0;
      // The hop of the solving move, if it is still in the air.
      if (lastFlight && lastFlight.active && lastFlight.forward) lastFlight.solving = true;
      env.buzz("heavy");
      env.submitBest(level);
      solvedText = `Level ${level} solved in ${movesOnBoard} ${moveWord(movesOnBoard)}`;
      env.setNote(solvedText);
      // The kept value already points at the next level.
      const next: Saved = { v: SAVE_VERSION, gen: GEN_VERSION, level: Math.min(level + 1, MAX_LEVEL), ops: [] };
      env.save(next);
      detectAt = -1;
      dirty = true;
      return;
    }
    env.setNote(movesOnBoard === 0 ? "" : `${movesOnBoard} ${moveWord(movesOnBoard)} so far`);
    if (flags[histLen] === UNKNOWN && !useful) flags[histLen] = DEAD;
    scheduleCheck();
    if (save) writeSave();
    dirty = true;
  }

  /** Keeps the level and the whole history (once per change, never per frame). */
  function writeSave(): void {
    const kept: Saved = { v: SAVE_VERSION, gen: GEN_VERSION, level, fp: fingerprint, ops: Array.from(ops.subarray(0, histLen)) };
    if (!baseIsStart) kept.base = boardText(base);
    env.save(kept);
  }

  // ------------------------------------------------------------ the dead-end check

  /**
   * Picks the next position to check: the one in play if unknown; else, if it
   * is dead, the nearest earlier position that is neither dead nor undecided,
   * while unknown, so the place Rewind goes back to (the last position proven
   * finishable) becomes known.
   */
  function scheduleCheck(): void {
    detectAt = -1;
    recheck = false;
    if (!ready || solved) return;
    let q = histLen;
    if (flags[q] === UNKNOWN) {
      startCheck(q);
      return;
    }
    if (flags[q] !== DEAD) return;
    while (q > 0 && (flags[q] === DEAD || flags[q] === UNDECIDED)) q--;
    if (flags[q] === UNKNOWN) startCheck(q);
  }

  function startCheck(q: number): void {
    boardAt(q, scratch);
    if (!hasUsefulMove(scratch) && !isSolved(scratch)) {
      // Dead without a search; the next position is picked on the next frame (no recursion).
      flags[q] = DEAD;
      recheck = true;
      return;
    }
    detectAt = q;
    detector.start(scratch);
    detectUnits++;
  }

  function checkStep(): void {
    let status: string;
    const before = detector.visited;
    try {
      status = detector.step(DETECT_WORK);
    } catch {
      status = "unknown";
    }
    detectUnits += detector.visited - before;
    if (status === "pending") return;
    const q = detectAt;
    flags[q] = status === "solved" ? FINISHABLE : status === "unsolvable" ? DEAD : UNDECIDED;
    // Along one line of play a finishable position has only finishable ones before it.
    if (flags[q] === FINISHABLE) {
      for (let i = q - 1; i >= 0 && flags[i] === UNKNOWN && ops[i] !== RESTART_OP; i--) flags[i] = FINISHABLE;
    }
    dirty = true;
    scheduleCheck();
  }

  /** The earliest position of the dead run that ends at the position in play, or -1 if it is not dead. */
  function firstDead(): number {
    if (flags[histLen] !== DEAD) return -1;
    let q = histLen;
    while (q > 0 && flags[q - 1] === DEAD) q--;
    return q;
  }

  /**
   * The stuck message shows, and with it Undo becomes Rewind. Only proven dead
   * ends are ever announced, and only once the place Rewind goes back to is
   * known, so the message never shows without its way out (in play that is
   * the same frame; right after a resume the check may need a few frames to
   * walk back first).
   */
  function stuck(): boolean {
    if (!ready || solved) return false;
    const q = firstDead();
    if (q < 0) return false;
    if (rewindTarget() === -2) return false;
    if (!useful) return true;
    if (q > 0 && flags[q - 1] === UNKNOWN) return false; // where it was entered is not known yet
    return histLen - q >= STUCK_REVEAL_MOVES;
  }

  /**
   * Where Rewind goes: the last position before the dead run that is proven
   * finishable, or -1 for a Restart (the start always is). Positions the check
   * could not decide are passed over, never landed on. -2 while a position on
   * the way back is not checked yet.
   */
  function rewindTarget(): number {
    let q = firstDead() - 1;
    while (q >= 0 && (flags[q] === DEAD || flags[q] === UNDECIDED)) q--;
    if (q < 0) return -1;
    return flags[q] === FINISHABLE ? q : -2;
  }

  /**
   * Undo has become Rewind: the stuck message shows (which needs the place
   * Rewind goes back to to be known: a position proven finishable, so Rewind
   * never lands on a dead end or on a position the check could not decide).
   */
  function rewindReady(): boolean {
    return stuck();
  }

  // ------------------------------------------------------------ motion

  function launch(from: number, to: number, amount: number, colour: number, time: number, forward: boolean): void {
    let slot: Flight | null = null;
    for (let i = 0; i < MAX_FLIGHTS; i++) {
      if (!flights[i]!.active) {
        slot = flights[i]!;
        break;
      }
    }
    if (!slot) {
      slot = flights[0]!;
      land(slot);
    }
    slot.active = true;
    slot.forward = forward;
    slot.solving = false;
    lastFlight = slot;
    slot.from = from;
    slot.to = to;
    slot.amount = amount;
    slot.colour = colour;
    slot.t = 0;
    slot.time = time;
    hidden[to] = hidden[to]! + amount;
  }

  /** Ends a flight. Quiet: it is being taken back, so a column it would have finished does not seal or buzz. */
  function land(f: Flight, quiet = false): void {
    if (!f.active) return;
    f.active = false;
    hidden[f.to] = Math.max(0, hidden[f.to]! - f.amount);
    if (!quiet && f.forward && hidden[f.to] === 0 && isFinished(board, f.to)) {
      sealT[f.to] = 0;
      // The solving move already buzzed (heavy) for the whole level; an
      // earlier hop still in the air when the level is solved buzzes as usual.
      if (!f.solving) env.buzz("light");
    }
    dirty = true;
  }

  /** Lands every flight touching column i at once, so a fast tap always acts on what is shown. */
  function settle(i: number, quiet = false): void {
    for (let k = 0; k < MAX_FLIGHTS; k++) {
      const f = flights[k]!;
      if (f.active && (f.from === i || f.to === i)) land(f, quiet);
    }
  }

  function settleAll(quiet = false): void {
    for (let k = 0; k < MAX_FLIGHTS; k++) land(flights[k]!, quiet);
  }

  // ------------------------------------------------------------ input

  /** The column a touch at (px, py) belongs to, or -1. */
  function hitColumn(px: number, py: number): number {
    if (!ready) return -1;
    let bestCol = -1;
    let bestD = Infinity;
    for (let i = 0; i < shape.columns; i++) {
      const left = layout.x[i]!;
      const top = layout.y[i]! - HEAD;
      const dx = Math.max(0, left - px, px - (left + layout.w));
      const dy = Math.max(0, top - py, py - (layout.y[i]! + layout.slotH));
      const dist = dx + dy;
      if (dist < bestD) {
        bestD = dist;
        bestCol = i;
      }
    }
    return bestD <= COLUMN_REACH ? bestCol : -1;
  }

  // The buttons showing now: kinds and left edges and widths, in reused arrays.
  const btnKind: Button[] = ["", ""];
  const btnX = new Float32Array(2);
  const btnW = new Float32Array(2);
  function buttonCount(): number {
    const inner = width - 2 * SIDE;
    if (!ready) return 0;
    if (solved) {
      if (solvedT < NEXT_SHOW) return 0;
      btnKind[0] = "next";
      btnX[0] = SIDE;
      btnW[0] = inner;
      return 1;
    }
    const left = Math.round(inner * RESTART_SHARE);
    btnKind[0] = "restart";
    btnX[0] = SIDE;
    btnW[0] = left;
    btnKind[1] = rewindReady() ? "rewind" : "undo";
    btnX[1] = SIDE + left + BTN_GAP;
    btnW[1] = inner - left - BTN_GAP;
    return 2;
  }

  function hitButton(px: number, py: number): Button {
    if (py < layout.barY - BUTTON_SLOP_Y || py > layout.barY + BAR_H + BUTTON_SLOP_Y) return "";
    const count = buttonCount();
    for (let i = 0; i < count; i++) {
      if (px >= btnX[i]! - BUTTON_SLOP_X && px <= btnX[i]! + btnW[i]! + BUTTON_SLOP_X) return btnKind[i]!;
    }
    return "";
  }

  function enabled(kind: Button): boolean {
    if (kind === "undo") return histLen > 0;
    if (kind === "restart") return restartable;
    if (kind === "next") return solvedT >= NEXT_SHOW + NEXT_GUARD;
    return true;
  }

  function press(kind: Button): void {
    if (kind === "next") {
      if (solved && enabled("next")) goNext();
      return;
    }
    if (!ready || solved) return;
    if (kind === "undo") {
      if (histLen === 0) return; // dimmed: nothing happens, the choice stays
      undo(true);
    } else if (kind === "rewind") {
      if (!rewind()) return;
    } else if (kind === "restart") {
      if (!doRestart()) return;
    }
    afterChange(true);
  }

  function select(i: number): void {
    settle(i);
    selected = i;
    liftT = 0;
    dirty = true;
  }

  function shake(i: number): void {
    shakeT[i] = 0;
    dirty = true;
  }

  /** A tap on column c, by the rules of choosing (spec section 2). */
  function tapColumn(c: number): void {
    if (selected < 0) {
      if (canLift(board, c)) select(c);
      else shake(c);
      return;
    }
    if (c === selected) {
      selected = -1;
      dirty = true;
      return;
    }
    if (doMove(selected, c)) {
      afterChange(true);
      return;
    }
    // Not a place this band can go: choose that column instead, or let go.
    if (canLift(board, c)) select(c);
    else {
      shake(c);
      selected = -1;
    }
  }

  // ------------------------------------------------------------ update

  function update(dt: number): void {
    live = true;
    if (selected >= 0 && liftT < 1) {
      liftT = Math.min(1, liftT + dt / LIFT_TIME);
      dirty = true;
    }
    for (let k = 0; k < MAX_FLIGHTS; k++) {
      const f = flights[k]!;
      if (!f.active) continue;
      f.t += dt / f.time;
      dirty = true;
      if (f.t >= 1) land(f);
    }
    for (let i = 0; i < MAX_COLUMNS; i++) {
      if (sealT[i]! < 1) {
        sealT[i] = Math.min(1, sealT[i]! + dt / SEAL_TIME);
        dirty = true;
      }
      if (shakeT[i]! < 1) {
        shakeT[i] = Math.min(1, shakeT[i]! + dt / SHAKE_TIME);
        dirty = true;
      }
    }
    if (dealT < DEAL_TIME + DEAL_STAGGER * MAX_COLUMNS) {
      dealT += dt;
      dirty = true;
    }
    if (solved && solvedT < NEXT_SHOW + NEXT_GUARD + WAVE_TIME + WAVE_STAGGER * MAX_COLUMNS) {
      solvedT += dt;
      dirty = true;
    }
    // One piece of work per frame: the level being waited for, else the
    // dead-end check, else the next level in the background (not for the menu
    // tile, whose picture stays on one level).
    if (!ready) {
      const before = waitT;
      waitT += dt;
      if (before < SHUFFLE_TEXT_AFTER && waitT >= SHUFFLE_TEXT_AFTER) dirty = true;
      workOnCurrent(WAIT_WORK);
    } else if (detectAt >= 0 || recheck) {
      const was = stuck();
      const wasRewind = rewindReady();
      if (recheck) scheduleCheck();
      else checkStep();
      if (stuck() !== was || rewindReady() !== wasRewind) dirty = true;
    } else if (!aheadLevel && level < MAX_LEVEL && !tile.on) {
      if (!ahead) ahead = new LevelJob(shapeFor(level + 1), shop);
      try {
        aheadLevel = makerStep(ahead, GEN_WORK);
      } catch {
        aheadLevel = fallbackLevel(ahead.shape);
      }
    }
    if (tile.on) tile.level = ready ? made : null;
  }

  // ------------------------------------------------------------ drawing

  /** Top of unit j (0 = bottom) of column i, at rest. */
  function unitTop(i: number, j: number): number {
    return layout.y[i]! + layout.slotH - PAD - (j + 1) * layout.unit;
  }

  /** How far column i's contents are displaced now: dropping in with a deal, hopping in the solved wave. */
  function columnOffset(i: number): number {
    let off = 0;
    const d = clamp01((dealT - i * DEAL_STAGGER) / DEAL_TIME);
    if (d < 1) off -= (1 - ease(d)) * (layout.y[i]! + layout.slotH);
    if (solved) {
      const w = clamp01((solvedT - WAVE_START - i * WAVE_STAGGER) / WAVE_TIME);
      off -= WAVE_HOP * Math.sin(Math.PI * w);
    }
    return off;
  }

  function shakeOffset(i: number): number {
    const t = shakeT[i]!;
    return t < 1 ? Math.sin(t * Math.PI * SHAKE_HALF_CYCLES) * SHAKE_PX * (1 - t) : 0;
  }

  /** Drawn as a sealed block: finished, and nothing still flying into it. */
  function sealedNow(i: number): boolean {
    return isFinished(board, i) && hidden[i] === 0;
  }

  /** Units of column i drawn at rest: below the lifted band and not in flight. */
  function restingUnits(i: number): number {
    const shown = board.heights[i]! - hidden[i]!;
    return i === selected ? shown - topRun(board, i) : shown;
  }

  function markRadius(): number {
    return Math.min(layout.unit, layout.w - 2 * PAD) * MARK_SHARE;
  }

  /** Every band of one colour at rest, as one path. */
  function drawRestingBands(ctx: CanvasRenderingContext2D, colour: number): void {
    let any = false;
    const bw = layout.w - 2 * PAD;
    for (let i = 0; i < shape.columns; i++) {
      if (sealedNow(i)) continue;
      const shown = restingUnits(i);
      const x = layout.x[i]! + PAD + shakeOffset(i);
      const off = columnOffset(i);
      let j = 0;
      while (j < shown) {
        const c = board.cells[i * board.cap + j]!;
        let k = j + 1;
        while (k < shown && board.cells[i * board.cap + k] === c) k++;
        if (c === colour) {
          if (!any) {
            ctx.fillStyle = COLOURS[colour]!;
            ctx.beginPath();
            any = true;
          }
          ctx.roundRect(x, unitTop(i, k - 1) + off + SEAM / 2, bw, (k - j) * layout.unit - SEAM, BAND_RADIUS);
        }
        j = k;
      }
    }
    if (any) ctx.fill();
  }

  /**
   * Marks of every unit at rest and of the lifted band (flying false), or of
   * the bands in flight (flying true): filled ones (stroked false) or drawn ones.
   */
  function drawMarks(ctx: CanvasRenderingContext2D, stroked: boolean, flying: boolean): void {
    const r = markRadius();
    const bw = layout.w - 2 * PAD;
    let any = false;
    for (let i = 0; i < shape.columns && !flying; i++) {
      if (sealedNow(i)) continue;
      const cx = layout.x[i]! + PAD + bw / 2 + shakeOffset(i);
      const off = columnOffset(i);
      const shown = board.heights[i]! - hidden[i]!;
      const lifted = i === selected ? topRun(board, i) : 0;
      const lift = lifted > 0 ? -LIFT * ease(liftT) : 0;
      for (let j = 0; j < shown; j++) {
        const mark = MARKS[board.cells[i * board.cap + j]!]!;
        if (strokedMark(mark) !== stroked) continue;
        if (!any) ctx.beginPath();
        any = true;
        drawn[board.cells[i * board.cap + j]!]!++;
        addMark(ctx, mark, cx, unitTop(i, j) + layout.unit / 2 + off + (j >= shown - lifted ? lift : 0), r);
      }
    }
    for (let k = 0; k < MAX_FLIGHTS && flying; k++) {
      const f = flights[k]!;
      if (!f.active) continue;
      const mark = MARKS[f.colour]!;
      if (strokedMark(mark) !== stroked) continue;
      flightPos(f);
      for (let u = 0; u < f.amount; u++) {
        if (!any) ctx.beginPath();
        any = true;
        drawn[f.colour]!++;
        addMark(ctx, mark, flightXY[0]! + bw / 2, flightXY[1]! + u * layout.unit + layout.unit / 2, r);
      }
    }
    if (!any) return;
    if (stroked) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(MARK_LINE_MIN, r * MARK_LINE_SHARE);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke();
    } else {
      ctx.fillStyle = INK;
      ctx.fill();
    }
  }

  // Flight position: the top-left of its band, in three legs (up until it
  // clears both columns' tops, across, down into place), into a reused pair.
  const flightXY = new Float32Array(2);
  function flightPos(f: Flight): void {
    const fromTop = unitTop(f.from, board.heights[f.from]! + f.amount - 1) - LIFT;
    const landed = board.heights[f.to]! - hidden[f.to]!;
    const toTop = unitTop(f.to, landed + f.amount - 1);
    const clear = Math.max(FLIGHT_TOP_MIN, Math.min(layout.y[f.from]!, layout.y[f.to]!) - f.amount * layout.unit - FLIGHT_CLEARANCE);
    const over = Math.min(fromTop, clear);
    const up = ease(f.t / UP_END);
    const across = ease((f.t - UP_END) / (DOWN_START - UP_END));
    const down = ease((f.t - DOWN_START) / (1 - DOWN_START));
    flightXY[0] = layout.x[f.from]! + PAD + (layout.x[f.to]! - layout.x[f.from]!) * across;
    flightXY[1] = f.t < DOWN_START ? fromTop + (over - fromTop) * up : over + (toTop - over) * down;
  }

  /** The message line now ("" for none). Hints show on levels 1 and 2 only. */
  function message(): string {
    if (tile.on) return "";
    if (!ready) return waitT >= SHUFFLE_TEXT_AFTER ? SHUFFLING : "";
    if (solved) return solvedT >= NEXT_SHOW ? solvedText : "";
    if (stuck()) return useful ? STUCK_TEXT : NO_MOVES_TEXT;
    if (level === 1) {
      if (!firstMoveDone) return selected < 0 ? HINT_LIFT : HINT_PLACE;
      return HINT_GOAL;
    }
    if (level === 2 && histLen === 0) return HINT_FREE;
    return "";
  }

  /**
   * Where a message line is drawn: on the message line above the buttons, which
   * the stuck and solved lines label; a hint (levels 1 and 2, small boards)
   * sits just below the board instead, so it reads with what it explains.
   */
  function messageY(text: string): number {
    if (text !== HINT_LIFT && text !== HINT_PLACE && text !== HINT_GOAL && text !== HINT_FREE) return layout.msgY;
    let bottom = 0;
    for (let i = 0; i < board.n; i++) bottom = Math.max(bottom, layout.y[i]! + layout.slotH);
    return Math.min(layout.msgY, bottom + HINT_BELOW);
  }

  function drawMessage(ctx: CanvasRenderingContext2D, text: string, colour: string): void {
    ctx.fillStyle = colour;
    ctx.font = FONT_MSG;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, width / 2, messageY(text));
  }

  /** One full draw. Draw order: background, caption, slots, landing outlines, bands, lifted band, marks, sealed columns, flights with their marks, message, buttons. */
  function draw(ctx: CanvasRenderingContext2D): void {
    // Every setting the picture depends on is set here first, so a full draw
    // looks the same whatever the context held before (its defaults after a
    // reset, or what the previous draw left).
    ctx.miterLimit = SENTINEL;
    ctx.globalAlpha = 1;
    ctx.setLineDash(NO_DASH);
    ctx.lineWidth = 2;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    ctx.font = FONT_MSG;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    drawn.fill(0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, width, height);
    // A word under the shell's corner number, so the number reads as a level
    // (not in the menu picture, which has no corner number).
    if (!tile.on) {
      ctx.fillStyle = MUTED;
      ctx.font = FONT_CAPTION;
      ctx.textAlign = "right";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("LEVEL", width - CAPTION_RIGHT, CAPTION_BASELINE);
    }

    // Empty slots, as one path.
    ctx.fillStyle = SLOT;
    ctx.beginPath();
    for (let i = 0; i < shape.columns; i++) {
      if (ready && sealedNow(i)) continue;
      ctx.roundRect(layout.x[i]! + shakeOffset(i), layout.y[i]!, layout.w, layout.slotH, SLOT_RADIUS);
    }
    ctx.fill();
    if (!ready) {
      // Slots of the coming level's shape, and "Shuffling…" if it takes a while.
      const text = message();
      if (text) drawMessage(ctx, text, MUTED);
      return;
    }

    // Where the chosen band can land, and how much of it.
    if (selected >= 0) {
      const colour = topColour(board, selected);
      ctx.strokeStyle = DASH_COLOURS[colour]!;
      ctx.lineWidth = DASH_WIDTH;
      ctx.setLineDash(DASH);
      ctx.beginPath();
      let any = false;
      for (let i = 0; i < shape.columns; i++) {
        const amount = moveAmount(board, selected, i);
        if (amount === 0) continue;
        any = true;
        ctx.roundRect(
          layout.x[i]! + PAD + 1,
          unitTop(i, board.heights[i]! + amount - 1) + 2,
          layout.w - 2 * PAD - 2,
          amount * layout.unit - 4,
          BAND_RADIUS,
        );
      }
      if (any) ctx.stroke();
      ctx.setLineDash(NO_DASH);
    }

    for (let c = 1; c <= shape.colours; c++) drawRestingBands(ctx, c);

    // The lifted band, with its outline.
    if (selected >= 0) {
      const run = topRun(board, selected);
      const h = board.heights[selected]!;
      const colour = topColour(board, selected);
      const x = layout.x[selected]! + PAD + shakeOffset(selected);
      const y = unitTop(selected, h - 1) - LIFT * ease(liftT) + columnOffset(selected);
      ctx.fillStyle = COLOURS[colour]!;
      ctx.beginPath();
      ctx.roundRect(x, y + SEAM / 2, layout.w - 2 * PAD, run * layout.unit - SEAM, BAND_RADIUS);
      ctx.fill();
      ctx.strokeStyle = OUTLINE;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(x - 1, y, layout.w - 2 * PAD + 2, run * layout.unit, BAND_RADIUS + 1);
      ctx.stroke();
    }

    drawMarks(ctx, false, false);
    drawMarks(ctx, true, false);

    // Sealed columns: one block of the colour with one large mark; a pop and a ring as they seal.
    for (let i = 0; i < shape.columns; i++) {
      if (!sealedNow(i)) continue;
      const colour = board.cells[i * board.cap]!;
      drawn[colour] = drawn[colour]! + board.cap;
      const t = clamp01(sealT[i]!);
      const pop = t < 1 ? 1 + SEAL_POP * Math.sin(Math.PI * t) : 1;
      const off = columnOffset(i);
      const w = layout.w * pop;
      const h = layout.slotH * pop;
      const cx = layout.x[i]! + layout.w / 2;
      const cy = layout.y[i]! + off + layout.slotH / 2;
      ctx.fillStyle = COLOURS[colour]!;
      ctx.beginPath();
      ctx.roundRect(cx - w / 2, cy - h / 2, w, h, SLOT_RADIUS);
      ctx.fill();
      const mark = MARKS[colour]!;
      const r = Math.min(layout.w * SEAL_MARK_W, layout.slotH * SEAL_MARK_H);
      ctx.beginPath();
      addMark(ctx, mark, cx, cy, r);
      if (strokedMark(mark)) {
        ctx.strokeStyle = INK;
        ctx.lineWidth = Math.max(SEAL_LINE_MIN, r * SEAL_LINE_SHARE);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      } else {
        ctx.fillStyle = INK;
        ctx.fill();
      }
      if (t > 0 && t < 1) {
        ctx.globalAlpha = 1 - t;
        ctx.strokeStyle = COLOURS[colour]!;
        ctx.lineWidth = RING_WIDTH;
        const g = RING_FROM + RING_GROW * t;
        ctx.beginPath();
        ctx.roundRect(layout.x[i]! - g, layout.y[i]! + off - g, layout.w + 2 * g, layout.slotH + 2 * g, SLOT_RADIUS + g);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // Bands in flight, over everything on the board (a hop down to the lower row passes over a column of the upper row).
    let flying = false;
    for (let k = 0; k < MAX_FLIGHTS; k++) {
      const f = flights[k]!;
      if (!f.active) continue;
      flying = true;
      flightPos(f);
      ctx.fillStyle = COLOURS[f.colour]!;
      ctx.beginPath();
      ctx.roundRect(flightXY[0]!, flightXY[1]! + SEAM / 2, layout.w - 2 * PAD, f.amount * layout.unit - SEAM, BAND_RADIUS);
      ctx.fill();
    }
    if (flying) {
      drawMarks(ctx, false, true);
      drawMarks(ctx, true, true);
    }

    const text = message();
    // Hints (levels 1 and 2), the stuck message and the solved line in full white; "Shuffling…" quiet.
    if (text) drawMessage(ctx, text, stuck() || solved || level <= 2 ? TEXT : MUTED);

    const count = tile.on ? 0 : buttonCount();
    for (let b = 0; b < count; b++) {
      const kind = btnKind[b]!;
      const primary = kind === "next" || kind === "rewind";
      const on = enabled(kind);
      ctx.fillStyle = primary ? ACCENT : SLOT;
      ctx.beginPath();
      ctx.roundRect(btnX[b]!, layout.barY, btnW[b]!, BAR_H, BUTTON_RADIUS);
      ctx.fill();
      if (!primary) {
        // An edge, so a dimmed button still reads as a button: drawn inside
        // the fill, so the button stays exactly BAR_H tall and BAR_BOTTOM up.
        ctx.strokeStyle = EDGE;
        ctx.lineWidth = EDGE_WIDTH;
        ctx.beginPath();
        ctx.roundRect(btnX[b]! + EDGE_WIDTH / 2, layout.barY + EDGE_WIDTH / 2, btnW[b]! - EDGE_WIDTH, BAR_H - EDGE_WIDTH, BUTTON_RADIUS - EDGE_WIDTH / 2);
        ctx.stroke();
      }
      ctx.globalAlpha = !on ? DIMMED_ALPHA : pressed === kind ? PRESSED_ALPHA : 1;
      ctx.fillStyle = primary ? ACCENT_TEXT : TEXT;
      ctx.font = FONT_BTN;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(LABELS[kind], btnX[b]! + btnW[b]! / 2, layout.barY + BAR_H / 2 + 1);
      ctx.globalAlpha = 1;
    }
  }

  function render(ctx: CanvasRenderingContext2D): void {
    // Drawn in full when something changed, when the context was reset (the
    // shell sets the canvas size, a new canvas), when called without an
    // update since the last call (a still frame behind a shell screen), and
    // every SAFETY_FRAMES frames anyway; otherwise the canvas keeps its picture.
    const reset = ctx.miterLimit !== SENTINEL;
    const still = !live;
    live = false;
    sinceDraw++;
    if (!dirty && !reset && !still && sinceDraw < SAFETY_FRAMES) return;
    draw(ctx);
    dirty = false;
    sinceDraw = 0;
  }

  // ------------------------------------------------------------ start

  env.setScore(level);
  workOnCurrent(CREATE_WORK);

  const game: ColourSortGame = {
    update,
    render,

    pointerDown(x, y) {
      downX = x;
      downY = y;
      dragging = false;
      pressed = hitButton(x, y);
      // Next acts only on a touch that began after its guard (like the shell's own screens): one put down earlier is ignored.
      if (pressed === "next" && !enabled("next")) pressed = "";
      downCol = pressed ? -1 : hitColumn(x, y);
      if (pressed) dirty = true;
    },

    pointerMove(x, y) {
      if (Math.abs(x - downX) + Math.abs(y - downY) > DRAG) dragging = true;
    },

    pointerUp(x, y) {
      const wasPressed = pressed;
      pressed = "";
      if (wasPressed) {
        // A button acts only if the finger lifts on the button it pressed.
        dirty = true;
        if (hitButton(x, y) === wasPressed) press(wasPressed);
        return;
      }
      if (!ready || solved) return;
      const upCol = hitColumn(x, y);
      if (dragging && downCol >= 0 && upCol >= 0 && upCol !== downCol && canLift(board, downCol)) {
        // Drag and drop: choose where the finger went down, then tap where it lifted.
        if (selected !== downCol) select(downCol);
        tapColumn(upCol);
        return;
      }
      const c = dragging ? upCol : downCol;
      if (c < 0) {
        // The background lets the choice go.
        if (selected >= 0) {
          selected = -1;
          dirty = true;
        }
        return;
      }
      tapColumn(c);
    },

    pointerCancel() {
      // Pause, a system gesture: the gesture is dropped and nothing else changes.
      pressed = "";
      dragging = false;
      downCol = -1;
      dirty = true;
    },

    columnPoint(i) {
      return [layout.x[i]! + layout.w / 2, layout.y[i]! + layout.slotH / 2];
    },

    buttonPoint(kind) {
      const count = buttonCount();
      for (let i = 0; i < count; i++) if (btnKind[i] === kind) return [btnX[i]! + btnW[i]! / 2, layout.barY + BAR_H / 2];
      return null;
    },

    searchBytes() {
      return detector.bytes + shop.bytes;
    },

    workDone() {
      return { gen: shop.spent, detect: detectUnits };
    },

    fullDraw(ctx) {
      draw(ctx);
    },

    drawnUnits() {
      return Array.from(drawn);
    },

    peek() {
      const f = ready ? flags[histLen]! : UNKNOWN;
      const shown: string[] = [];
      const count = buttonCount();
      const dimmed: string[] = [];
      for (let i = 0; i < count; i++) {
        shown.push(btnKind[i]!);
        if (!enabled(btnKind[i]!)) dimmed.push(btnKind[i]!);
      }
      let inFlight = 0;
      for (const fl of flights) if (fl.active) inFlight++;
      return {
        level,
        ready,
        kind: shape.kind,
        colours: shape.colours,
        cap: shape.cap,
        columns: shape.columns,
        spare: shape.spare,
        board: ready ? boardText(board) : "",
        start: ready ? boardText(start) : "",
        selected,
        moves: movesOnBoard,
        history: histLen,
        solved,
        stuck: stuck(),
        verdict: f === FINISHABLE ? "finishable" : f === DEAD ? "dead" : f === UNDECIDED ? "undecided" : "unknown",
        flights: inFlight,
        message: message(),
        buttons: shown,
        dimmed,
        canUndo: ready && !solved && histLen > 0,
        canRestart: ready && !solved && restartable,
        nextActive: solved && enabled("next"),
        layout: { rows: layout.rows, w: layout.w, unit: layout.unit, slotH: layout.slotH, barY: layout.barY },
        fallback: !!made && made.fallback,
      };
    },
  };
  return game;
}

// ---------------------------------------------------------------- the menu picture

/** The level the menu tile is staged on (levels before it are solved by their certificates). */
const TILE_LEVEL = 8;
/**
 * Level 8's staged moves, source and destination in turn. They gather the
 * four dots into column 3, which seals with one large dot (the plus column,
 * whose large mark read as an "add" button on the tile, stays unsealed).
 */
const TILE_MOVES = [1, 4, 1, 5, 3, 5, 3, 1, 5, 3];
/** The column chosen at the end: its blue band lifts with two dashed places to land. */
const TILE_CHOSEN = 0;
/** Frames the staging script waits at most for the game to make a level, one frame (s) at a time. */
const TILE_WAIT_FRAMES = 600;
const TILE_FRAME = 1 / 60;
/** Pauses of the staging script (seconds): before a level's first move, after each move, after a solve, before and after the choice. */
const TILE_SETTLE = 0.5;
const TILE_AFTER_MOVE = 0.35;
const TILE_AFTER_SOLVE = 1.2;
const TILE_BEFORE_CHOICE = 0.5;
const TILE_AFTER_CHOICE = 0.3;

export const colourSort: GameDef = {
  id: "colour-sort",
  name: "Unmix",
  tagline: "Tap a column, tap where it goes. One colour each.",
  color: "#a583f5",
  scoreLabel: "Level",
  create: (env) => createColourSort(env),
  preview(player) {
    // A new player's run (the preview never sees a save or a best): solve
    // levels 1 to 7 by their certificates, then on level 8 play the staged
    // moves and choose a column, so the tile shows a sealed column, a lifted
    // band and the two dashed places it can land (one of them part of a
    // column). The button row is left out of the tile (the card's name covers
    // the bottom of the picture). The run never ends and nothing is kept: the
    // preview's save is the shell's no-op. Each level is made once, by the
    // game; the switch shows the script the level in play.
    const tile = lastTile;
    lastTile = null;
    if (!tile) return;
    tile.on = true;
    const { width, height } = player;
    const tap = (x: number, y: number) => {
      player.down(x, y);
      player.up();
    };
    for (let l = 1; l <= TILE_LEVEL; l++) {
      for (let k = 0; k < TILE_WAIT_FRAMES && tile.level?.shape.level !== l; k++) player.wait(TILE_FRAME);
      const lv = tile.level;
      if (!lv || lv.shape.level !== l) return; // not expected: the tile shows whatever is on the board
      const lay = layoutFor(width, height, lv.shape.columns, lv.shape.cap);
      const at = (i: number): [number, number] => [lay.x[i]! + lay.w / 2, lay.y[i]! + lay.slotH / 2];
      player.wait(TILE_SETTLE);
      if (l === TILE_LEVEL) {
        for (let k = 0; k < TILE_MOVES.length; k += 2) {
          tap(...at(TILE_MOVES[k]!));
          tap(...at(TILE_MOVES[k + 1]!));
          player.wait(TILE_AFTER_MOVE);
        }
        player.wait(TILE_BEFORE_CHOICE);
        tap(...at(TILE_CHOSEN));
        player.wait(TILE_AFTER_CHOICE);
        return;
      }
      for (const mv of lv.solution) {
        tap(...at((mv / MOVE_BASE) | 0));
        tap(...at(mv % MOVE_BASE));
        player.wait(TILE_AFTER_MOVE);
      }
      player.wait(TILE_AFTER_SOLVE);
      // Next level is the only way on: the wide button where the bar is.
      tap(width / 2, height - BAR_BOTTOM - BAR_H / 2);
    }
  },
};
