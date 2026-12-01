// Unmix: the level curve and the level maker. Every level is made from its
// number alone, the same on every phone, and is shown only once the search has
// found a way to finish it (the certificate, kept with the level).
//
// Making a level: deal candidate boards from a seeded random stream; drop the
// ones that fail cheap filters; prove the rest with the search (and, on the
// opening levels, with the forgiving check: no reachable position may be a
// dead end); measure each proven candidate by how often a simple greedy player
// without undo finishes it; after a fixed number of proven candidates, keep the
// one whose measure is closest to the level's target. Everything is counted in
// units of work and done in slices, so it can be spread over frames; the
// result never depends on the slicing. If no candidate is found within a fixed
// number of deals, a fallback board that is solvable by construction is used.
//
// Determinism: integer arithmetic only (Math.imul, shifts, +, floor of exact
// products), no Math.random, no clock, no object-key order; candidates are
// accepted by counts, never by time. Any change here that changes a level must
// bump GEN_VERSION and the tests' golden digest together.

import {
  MAX_CAP,
  MAX_COLUMNS,
  MAX_COLOURS,
  Rng,
  applyMove,
  bandsTotal,
  copyBoard,
  isFinished,
  isPointless,
  isSolved,
  moveAmount,
  newBoard,
  seedFor,
  topRun,
} from "./colour-sort-rules.ts";
import type { Board } from "./colour-sort-rules.ts";
import { ForgivingCheck, MOVE_BASE, Search } from "./colour-sort-search.ts";

// ---------------------------------------------------------------- constants

/** Changes whenever the level maker would make a different level for any number (kept in saves). */
export const GEN_VERSION = 1;

/** First level of the plateau: from here on the pools below are used for ever. */
export const PLATEAU = 40;
/** First tight level (every level ending in 3 or 8 from here). */
export const TIGHT_FROM = 18;
/** Levels in a rhythm cycle: ...5 and ...0 are breathers, ...3 and ...8 tight, the rest normal. */
const RHYTHM = 5;
/** Position in the cycle of a breather and of a tight level. */
const BREATHER_AT = 0;
const TIGHT_AT = 3;

/** Greedy target (share of greedy runs without undo that finish) of a normal level at level 11. */
const NORMAL_TARGET_RAMP = 0.9;
/** ... at the start of the plateau. */
const NORMAL_TARGET_PLATEAU = 0.5;
/** ... after the slow drift (the cap: lower is harder). */
const NORMAL_TARGET_CAP = 0.35;
/** Levels over which the normal target drifts from NORMAL_TARGET_PLATEAU to NORMAL_TARGET_CAP. */
const DRIFT_LEVELS = 360;
/** Greedy target of a tight level (a spike). */
const TIGHT_TARGET = 0.1;
/** Greedy target of a breather (easier, still a puzzle). */
const BREATHER_TARGET = 0.7;
/** Proven candidates made per kind before the one closest to its target is kept. */
const NORMAL_CANDIDATES = 4;
const TIGHT_CANDIDATES = 2;
const BREATHER_CANDIDATES = 2;

/** Units (colours x capacity) of a ramp normal board: RAMP_UNITS_START at level 11, RAMP_UNITS_END at PLATEAU - 1. */
const RAMP_UNITS_START = 16;
const RAMP_UNITS_END = 30;
/** A ramp board of at most this many units may have columns of 3; of more, columns of 5 (4 is always allowed). */
const RAMP_SMALL_UNITS = 24;
/** Colours on a ramp board, at least and at most. */
const RAMP_MIN_COLOURS = 4;
const RAMP_MAX_COLOURS = 8;
/** Empty columns on ramp normal boards and breathers. */
const RAMP_SPARE = 2;

/** Fewest moves of work (bands minus colours) for a deal to be kept, after the opening levels. */
const MIN_WORK = 4;
/** Level 1's deal must need exactly this much work (about three moves: it teaches the rule by itself). */
const FIRST_LEVEL_WORK = 2;
/** The opening levels' least work: min(OPENING_WORK_BASE + floor(L / 2), OPENING_WORK_MAX). */
const OPENING_WORK_BASE = 2;
const OPENING_WORK_MAX = 4;
/** No upper limit on the work of a deal (bands minus colours never reaches it). */
const NO_MAX_WORK = 99;

/** Positions the search may visit for one candidate before the candidate is dropped. */
export const CANDIDATE_STATES = 2000;
/** Positions the forgiving check may find for one opening candidate. */
export const FORGIVING_LIMIT = 1500;
/** Units given to the forgiving check per inner call (it may run over by one position's moves). */
const FORGIVING_SLICE = 64;
/** Deals tried for one level before the fallback is used. */
export const MAX_DEALS = 400;
/** Greedy runs per proven candidate (the thought measure). */
export const GREEDY_RUNS = 6;
/** Depth limit of the level maker's search (no certificate is longer). */
export const SEARCH_DEPTH = 400;
/** Fixed-point scale of the distance between a candidate's greedy wins and its target. */
const TARGET_SCALE = 1000;
/** A budget large enough that makeLevel finishes a level in one step. */
const ONE_GO = 1 << 20;

/** Seed salts: the shape picks, each deal, and each greedy run (see seedFor). */
const SHAPE_SALT = 0x5a9e;
const DEAL_SALT = 1;
const GREEDY_SALT = 0x6e3d;

export type Kind = "intro" | "normal" | "tight" | "breather";

/** Everything about a level that is known from its number before any deal. */
export interface Shape {
  level: number;
  kind: Kind;
  colours: number;
  cap: number;
  /** Columns on the board. */
  columns: number;
  /** Columns that start empty. 0 means the free room is scattered over the columns instead. */
  spare: number;
  /** The opening levels: no reachable position may be a dead end. */
  forgiving: boolean;
  /** Proven candidates to choose among. */
  candidates: number;
  /** The share of greedy runs (no undo) that should finish the chosen board, 0..1. */
  target: number;
  /** Fewest moves of work by the lower bound (bands minus colours) for a deal to be kept. */
  minWork: number;
  /** Most moves of work by the lower bound (only the first level uses it). */
  maxWork: number;
}

// ---------------------------------------------------------------- the curve

/** Levels 1 to 10: [colours, capacity, empty columns]. Each adds one thing; none can be stranded. */
const INTRO: readonly (readonly [number, number, number])[] = [
  [2, 3, 1],
  [2, 4, 1],
  [3, 3, 1],
  [3, 3, 2],
  [3, 4, 2],
  [4, 3, 2],
  [4, 4, 1],
  [4, 4, 2],
  [5, 3, 2],
  [5, 4, 2],
];
/** The first level after the opening. */
const RAMP_FROM = INTRO.length + 1;

/** A board size: colours, capacity, empty columns, columns. */
type Size = readonly [number, number, number, number];

/**
 * The plateau's pools (from level PLATEAU on). Normal boards hold two
 * columns' worth of room in two empty columns; tight boards hold one column's
 * worth, in one empty column or scattered over the columns; breathers are
 * smaller boards with two empty columns. Every size in the three pools is
 * different, so a change of kind is always a change of shape.
 */
const NORMAL: readonly Size[] = [
  [7, 4, 2, 9],
  [8, 4, 2, 10],
  [6, 5, 2, 8],
  [7, 5, 2, 9],
  [8, 5, 2, 10],
];
const TIGHT: readonly Size[] = [
  [5, 4, 1, 6],
  [6, 4, 1, 7],
  [7, 3, 1, 8],
  [5, 5, 1, 6],
  [6, 4, 0, 7],
  [7, 3, 0, 8],
  [8, 3, 0, 9],
];
const BREATHER: readonly Size[] = [
  [6, 4, 2, 8],
  [7, 3, 2, 9],
  [8, 3, 2, 10],
];
/** The ramp's tight boards (levels TIGHT_FROM to PLATEAU - 1): small ones. */
const RAMP_TIGHT: readonly Size[] = [
  [4, 4, 1, 5],
  [5, 3, 1, 6],
  [5, 4, 1, 6],
];

/** The visible rhythm from level 11: levels ending in 5 or 0 are breathers, in 3 or 8 tight (from TIGHT_FROM), the rest normal. */
export function kindFor(level: number): Kind {
  if (level <= INTRO.length) return "intro";
  const r = level % RHYTHM;
  if (r === BREATHER_AT) return "breather";
  if (r === TIGHT_AT && level >= TIGHT_FROM) return "tight";
  return "normal";
}

/** The normal pool index of a plateau level before the no-repeat rule (depends on the level alone). */
function rawNormalPick(level: number): number {
  return new Rng(seedFor(level, SHAPE_SALT)).int(NORMAL.length);
}

/** A ramp normal or breather size (levels RAMP_FROM to PLATEAU - 1). */
function rampSize(level: number, breather: boolean): Size {
  const rng = new Rng(seedFor(level, SHAPE_SALT));
  const units =
    RAMP_UNITS_START + Math.floor(((level - RAMP_FROM) * (RAMP_UNITS_END - RAMP_UNITS_START)) / (PLATEAU - 1 - RAMP_FROM));
  // The capacities allowed, smallest first: 3 on small boards, always 4, 5 on large ones.
  const small = units <= RAMP_SMALL_UNITS;
  const large = units > RAMP_SMALL_UNITS;
  const choices = 1 + (small ? 1 : 0) + (large ? 1 : 0);
  const cap = (small ? 3 : 4) + rng.int(choices);
  let colours = Math.max(RAMP_MIN_COLOURS, Math.min(RAMP_MAX_COLOURS, Math.round(units / cap)));
  if (breather) colours = Math.max(RAMP_MIN_COLOURS, colours - 1);
  return [colours, cap, RAMP_SPARE, colours + RAMP_SPARE];
}

/** The shape of level `level` (from its number alone). */
export function shapeFor(level: number): Shape {
  const L = Math.max(1, Math.floor(level));
  if (L <= INTRO.length) {
    const [colours, cap, spare] = INTRO[L - 1]!;
    return {
      level: L,
      kind: "intro",
      colours,
      cap,
      columns: colours + spare,
      spare,
      forgiving: true,
      candidates: 1,
      target: 1,
      minWork: L === 1 ? FIRST_LEVEL_WORK : Math.min(OPENING_WORK_BASE + (L >> 1), OPENING_WORK_MAX),
      maxWork: L === 1 ? FIRST_LEVEL_WORK : NO_MAX_WORK,
    };
  }
  const kind = kindFor(L);
  const rng = new Rng(seedFor(L, SHAPE_SALT + 1));
  const ramp = L < PLATEAU;
  let size: Size;
  let target: number;
  let candidates: number;
  if (kind === "tight") {
    size = ramp ? RAMP_TIGHT[rng.int(RAMP_TIGHT.length)]! : TIGHT[rng.int(TIGHT.length)]!;
    target = TIGHT_TARGET;
    candidates = TIGHT_CANDIDATES;
  } else if (kind === "breather") {
    size = ramp ? rampSize(L, true) : BREATHER[rng.int(BREATHER.length)]!;
    target = BREATHER_TARGET;
    candidates = BREATHER_CANDIDATES;
  } else if (ramp) {
    size = rampSize(L, false);
    // From easy (most greedy runs finish) at level 11 to the plateau's start.
    target = NORMAL_TARGET_RAMP + ((NORMAL_TARGET_PLATEAU - NORMAL_TARGET_RAMP) * (L - RAMP_FROM)) / (PLATEAU - RAMP_FROM);
    candidates = NORMAL_CANDIDATES;
  } else {
    let pick = rawNormalPick(L);
    // Never the same normal board twice running (normal levels come at most two in a row).
    if (kindFor(L - 1) === "normal" && L - 1 >= PLATEAU && rawNormalPick(L - 1) === pick) {
      pick = (pick + 1 + rng.int(NORMAL.length - 1)) % NORMAL.length;
    }
    size = NORMAL[pick]!;
    const drift = Math.min(1, (L - PLATEAU) / DRIFT_LEVELS);
    target = NORMAL_TARGET_PLATEAU + (NORMAL_TARGET_CAP - NORMAL_TARGET_PLATEAU) * drift;
    candidates = NORMAL_CANDIDATES;
  }
  const [colours, cap, spare, columns] = size;
  return {
    level: L,
    kind,
    colours,
    cap,
    columns,
    spare,
    forgiving: false,
    candidates,
    target,
    minWork: MIN_WORK,
    maxWork: NO_MAX_WORK,
  };
}

// ---------------------------------------------------------------- the level maker

export interface Level {
  shape: Shape;
  start: Board;
  /** A way to finish it, as move codes s * MOVE_BASE + d: the certificate. */
  solution: number[];
  /** Deals tried. */
  deals: number;
  /** Proven candidates found (at most shape.candidates). */
  proven: number;
  /** Greedy finishes of the chosen board, out of GREEDY_RUNS. */
  greedy: number;
  /** Units of work in all: the deterministic cost of making the level. */
  work: number;
  /** True when no candidate was found and the fallback board is used. */
  fallback: boolean;
}

/** The memory a level maker works in, allocated once and reused for every level. */
export class Workshop {
  readonly search = new Search(CANDIDATE_STATES, SEARCH_DEPTH);
  readonly forgiving = new ForgivingCheck(FORGIVING_LIMIT);
  readonly greedy = new GreedyPlayer();
  /** The deal being proven, and the best candidate so far with its certificate. */
  readonly candidate = newBoard(MAX_COLUMNS, MAX_CAP);
  readonly best = newBoard(MAX_COLUMNS, MAX_CAP);
  readonly bestPath = new Uint16Array(SEARCH_DEPTH);
  /** The shuffled units of a deal. */
  readonly units = new Uint8Array(MAX_COLUMNS * MAX_CAP);
  /**
   * Units of work actually done in this workshop so far, by every job (a deal,
   * a search's starting position and each position it visits, each move the
   * forgiving check tries or position it walks back, each greedy move). For
   * the tests: one step(budget) does at most budget units plus one position's
   * moves (at most 90).
   */
  spent = 0;

  /** Bytes held by the typed arrays. */
  get bytes(): number {
    return (
      this.search.bytes +
      this.forgiving.bytes +
      this.greedy.bytes +
      2 * (MAX_COLUMNS * MAX_CAP + MAX_COLUMNS) +
      this.bestPath.byteLength +
      this.units.byteLength
    );
  }
}

/** The steps of making a level, in LevelJob.phase. */
const PHASE_DEAL = 0;
const PHASE_FORGIVING = 1;
const PHASE_SEARCH = 2;
const PHASE_GREEDY = 3;

/**
 * Makes one level in slices: call step(budget) until it returns the level.
 * One unit of work is one deal, one position visited by the search or the
 * forgiving check, or one greedy move. Only one job may use a workshop at a
 * time (a job that is set aside and taken up again must not have had another
 * job run in its workshop meanwhile).
 */
export class LevelJob {
  readonly shape: Shape;
  done: Level | null = null;
  /** Units of work done so far (each forgiving call counted at its budget). */
  work = 0;
  private readonly shop: Workshop;
  private deals = 0;
  private proven = 0;
  private phase = PHASE_DEAL;
  /** Greedy runs done and won on the candidate being measured. */
  private run = 0;
  private wins = 0;
  private bestScore = -1;
  private bestGreedy = 0;
  private bestLength = 0;

  constructor(shape: Shape, shop: Workshop) {
    this.shape = shape;
    this.shop = shop;
  }

  step(budget: number): Level | null {
    if (this.done) return this.done;
    const sh = this.shape;
    const shop = this.shop;
    let left = budget;
    while (left > 0) {
      if (this.phase === PHASE_DEAL) {
        if (this.proven >= sh.candidates || this.deals >= MAX_DEALS) return this.finish();
        const ok = deal(sh, this.deals, shop.candidate, shop.units);
        this.deals++;
        left--;
        this.work++;
        shop.spent++;
        if (!ok) continue;
        if (sh.forgiving) {
          shop.forgiving.start(shop.candidate);
          this.phase = PHASE_FORGIVING;
        } else {
          // The search's starting position is one unit.
          shop.search.start(shop.candidate, CANDIDATE_STATES);
          left--;
          this.work++;
          shop.spent++;
          this.phase = PHASE_SEARCH;
        }
      } else if (this.phase === PHASE_FORGIVING) {
        const used = Math.min(left, FORGIVING_SLICE);
        const status = shop.forgiving.step(used);
        // A forgiving step may run over by one position's moves: the work is
        // charged its budget, and what it really did is taken from what is left.
        left -= Math.max(used, shop.forgiving.lastUsed);
        this.work += used;
        shop.spent += shop.forgiving.lastUsed;
        if (status === "pending") continue;
        if (status !== "forgiving") {
          this.phase = PHASE_DEAL;
          continue;
        }
        shop.search.start(shop.candidate, CANDIDATE_STATES);
        left--;
        this.work++;
        shop.spent++;
        this.phase = PHASE_SEARCH;
      } else if (this.phase === PHASE_SEARCH) {
        const before = shop.search.visited;
        const status = shop.search.step(left);
        const used = Math.max(1, shop.search.visited - before);
        left -= used;
        this.work += used;
        shop.spent += shop.search.visited - before;
        if (status === "pending") continue;
        if (status !== "solved") {
          // Unsolvable, or not proven within the limit: never shown.
          this.phase = PHASE_DEAL;
          continue;
        }
        this.proven++;
        if (sh.candidates <= 1) {
          this.keep(0);
          return this.finish();
        }
        this.run = 0;
        this.wins = 0;
        shop.greedy.start(shop.candidate, seedFor(sh.level, GREEDY_SALT + this.deals * GREEDY_RUNS));
        this.phase = PHASE_GREEDY;
      } else {
        const status = shop.greedy.step(left);
        left -= shop.greedy.lastUsed;
        this.work += shop.greedy.lastUsed;
        shop.spent += shop.greedy.lastUsed;
        if (status === "playing") continue;
        if (status === "won") this.wins++;
        this.run++;
        if (this.run < GREEDY_RUNS) {
          shop.greedy.start(shop.candidate, seedFor(sh.level, GREEDY_SALT + this.deals * GREEDY_RUNS + this.run));
          continue;
        }
        this.keep(this.wins);
        this.phase = PHASE_DEAL;
      }
    }
    return null;
  }

  // Keeps the candidate just measured if it is the closest so far to the target
  // (ties: the earlier candidate).
  private keep(wins: number): void {
    const sh = this.shape;
    const distance = Math.abs(wins * TARGET_SCALE - Math.round(sh.target * TARGET_SCALE) * GREEDY_RUNS);
    // Any distance is below TARGET_SCALE * GREEDY_RUNS, so every score is positive.
    const score = TARGET_SCALE * TARGET_SCALE - distance;
    if (score <= this.bestScore) return;
    this.bestScore = score;
    this.bestGreedy = wins;
    copyBoard(this.shop.candidate, this.shop.best);
    const search = this.shop.search;
    this.bestLength = search.pathLength;
    for (let i = 0; i < search.pathLength; i++) this.shop.bestPath[i] = search.path[i]!;
  }

  private finish(): Level {
    const sh = this.shape;
    if (this.bestScore < 0) {
      this.done = fallbackLevel(sh);
      this.done.deals = this.deals;
      this.done.work = this.work;
      return this.done;
    }
    const start = newBoard(sh.columns, sh.cap);
    copyBoard(this.shop.best, start);
    const solution: number[] = [];
    for (let i = 0; i < this.bestLength; i++) solution.push(this.shop.bestPath[i]!);
    this.done = {
      shape: sh,
      start,
      solution,
      deals: this.deals,
      proven: this.proven,
      greedy: this.bestGreedy,
      work: this.work,
      fallback: false,
    };
    return this.done;
  }
}

/** The stream of the deal being made (reseeded for every deal, so dealing allocates nothing). */
const dealRng = new Rng(0);

/**
 * Deal number `a` of a level into `into`: the colours' units shuffled
 * (Fisher-Yates) and laid bottom first into the columns. With empty columns
 * (spare > 0) the first `colours` columns are full and the rest empty; with
 * scattered room (spare 0) the free places are spread over the columns,
 * none of which is left empty. Returns false for a deal the cheap filters drop.
 */
export function deal(sh: Shape, a: number, into: Board, units: Uint8Array): boolean {
  const rng = dealRng;
  rng.reseed(seedFor(sh.level, DEAL_SALT + a));
  const { colours, cap, columns } = sh;
  const total = colours * cap;
  for (let i = 0; i < total; i++) units[i] = 1 + ((i / cap) | 0);
  for (let i = total - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    const t = units[i]!;
    units[i] = units[j]!;
    units[j] = t;
  }
  into.n = columns;
  into.cap = cap;
  into.cells.fill(0);
  into.heights.fill(0);
  // The first columns - spare columns start full; the last `spare` start empty.
  // Any room beyond that is scattered: free places are taken away one at a
  // time from a random filled column that keeps at least one unit.
  const filled = columns - sh.spare;
  for (let i = 0; i < filled; i++) into.heights[i] = cap;
  for (let free = filled * cap - total; free > 0; free--) {
    let open = 0;
    for (let i = 0; i < filled; i++) if (into.heights[i]! > 1) open++;
    let pick = rng.int(open);
    for (let i = 0; i < filled; i++) {
      if (into.heights[i]! <= 1) continue;
      if (pick-- === 0) {
        into.heights[i] = into.heights[i]! - 1;
        break;
      }
    }
  }
  let u = 0;
  for (let i = 0; i < columns; i++) for (let j = 0; j < into.heights[i]!; j++) into.cells[i * cap + j] = units[u++]!;
  // Filters: enough work to do (and not too much on level 1), nothing finished, well mixed.
  if (isSolved(into)) return false;
  const work = bandsTotal(into) - colours;
  if (work < sh.minWork || work > sh.maxWork) return false;
  for (let i = 0; i < columns; i++) if (isFinished(into, i)) return false;
  let same = 0;
  for (let i = 0; i < columns; i++) {
    for (let j = 1; j < into.heights[i]!; j++) if (into.cells[i * cap + j] === into.cells[i * cap + j - 1]) same++;
  }
  // Level 1 is exempt: its two colours cannot be two moves from solved and also well mixed.
  return sh.level === 1 || same <= Math.max(1, colours >> 1);
}

/**
 * A board that is solvable by construction, for when no deal is found (never
 * seen in levels 1 to 20000; the tests force it). Column i (i < k) holds
 * colour i+1 below and one unit of the next colour on top; two empty columns
 * follow. Its certificate: the top of column 0 into the first empty column,
 * then each column's top onto the column after it, from the last column
 * back, and finally the waiting unit onto column 1. Always inside every array
 * bound: at most MAX_COLUMNS columns of at most MAX_CAP.
 */
export function fallbackLevel(sh: Shape): Level {
  const k = Math.max(2, Math.min(sh.colours, MAX_COLUMNS - 2, MAX_COLOURS));
  const cap = Math.max(2, Math.min(sh.cap, MAX_CAP));
  const shape: Shape = { ...sh, colours: k, cap, columns: k + 2, spare: 2, forgiving: false };
  const start = newBoard(k + 2, cap);
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < cap - 1; j++) start.cells[i * cap + j] = i + 1;
    start.cells[i * cap + cap - 1] = ((i + 1) % k) + 1;
    start.heights[i] = cap;
  }
  const solution: number[] = [0 * MOVE_BASE + k, (k - 1) * MOVE_BASE + 0];
  for (let j = k - 2; j >= 1; j--) solution.push(j * MOVE_BASE + j + 1);
  solution.push(k * MOVE_BASE + 1);
  return { shape, start, solution, deals: 0, proven: 0, greedy: 0, work: 0, fallback: true };
}

// ---------------------------------------------------------------- the thought measure

export type GreedyStatus = "idle" | "playing" | "won" | "lost";

/** How the greedy player ranks a move (higher first). */
const RANK_EMPTY = 0;
const RANK_PART = 1;
const RANK_WHOLE = 2;
const RANK_FINISH = 3;
/** Mixing constants of the greedy player's order-free position hash. */
const HASH_UNIT = 11;
const HASH_SEED = 0x9e3779b9;
const HASH_MUL_1 = 0x85ebca6b;
const HASH_MUL_2 = 0xc2b2ae35;
const HASH_SUM_MUL = 31;

/**
 * A simple player with no undo: each turn it makes the move that looks best
 * right now (one that finishes a column, else a whole band onto its colour,
 * else part of a band onto its colour, else a move into the first empty
 * column), choosing among equals at random, never a pointless move and never
 * back to a position it has already been in. It loses when it has no such
 * move or after MOVE_CAP moves. One unit of work is one move.
 */
export class GreedyPlayer {
  /** Moves after which a run counts as lost. */
  static readonly MOVE_CAP = 120;
  /** Positions remembered per run (later ones are not remembered). */
  static readonly SEEN = 256;
  status: GreedyStatus = "idle";
  moves = 0;
  /** Units of work done by the last step call. */
  lastUsed = 0;
  private readonly board = newBoard(MAX_COLUMNS, MAX_CAP);
  private readonly seen = new Uint32Array(GreedyPlayer.SEEN);
  private seenCount = 0;
  private readonly options = new Uint16Array(MAX_COLUMNS * MAX_COLUMNS);
  /** Reseeded for every run, so a run allocates nothing. */
  private readonly rng = new Rng(0);

  /** Bytes held by the typed arrays. */
  get bytes(): number {
    return this.board.cells.byteLength + this.board.heights.byteLength + this.seen.byteLength + this.options.byteLength;
  }

  /** Begins a run on a copy of `from`, choosing among equal moves with the stream from `seed`. */
  start(from: Board, seed: number): void {
    copyBoard(from, this.board);
    this.rng.reseed(seed);
    this.moves = 0;
    this.seenCount = 0;
    this.remember();
    this.status = isSolved(this.board) ? "won" : "playing";
  }

  /** Makes at most `budget` moves. */
  step(budget: number): GreedyStatus {
    this.lastUsed = 0;
    const b = this.board;
    while (this.status === "playing" && this.lastUsed < budget) {
      this.lastUsed++;
      let firstEmpty = -1;
      for (let i = 0; i < b.n; i++) {
        if (b.heights[i] === 0) {
          firstEmpty = i;
          break;
        }
      }
      let bestRank = -1;
      let count = 0;
      for (let s = 0; s < b.n; s++) {
        for (let d = 0; d < b.n; d++) {
          const amount = moveAmount(b, s, d);
          if (amount === 0 || isPointless(b, s, d)) continue;
          const hd = b.heights[d]!;
          if (hd === 0 && d !== firstEmpty) continue;
          let rank: number;
          if (hd === 0) rank = RANK_EMPTY;
          else if (hd + amount === b.cap && topRun(b, d) === hd) rank = RANK_FINISH;
          else rank = amount === topRun(b, s) ? RANK_WHOLE : RANK_PART;
          if (rank < bestRank) continue;
          // Skip a move back into a position already visited.
          applyMove(b, s, d, amount);
          const repeat = this.wasSeen();
          applyMove(b, d, s, amount);
          if (repeat) continue;
          if (rank > bestRank) {
            bestRank = rank;
            count = 0;
          }
          this.options[count++] = s * MOVE_BASE + d;
        }
      }
      if (count === 0 || this.moves >= GreedyPlayer.MOVE_CAP) {
        this.status = "lost";
        break;
      }
      // No draw from the stream when there is only one choice.
      const move = this.options[count === 1 ? 0 : this.rng.int(count)]!;
      const s = (move / MOVE_BASE) | 0;
      const d = move % MOVE_BASE;
      applyMove(b, s, d, moveAmount(b, s, d));
      this.moves++;
      this.remember();
      if (isSolved(b)) this.status = "won";
    }
    return this.status;
  }

  // A position's fingerprint up to swapping columns: the sum and the xor of a
  // mixed code per column (order-free). Collisions only make the player more
  // cautious; they never change a level's proof.
  private hash(): number {
    const b = this.board;
    let sum = 0;
    let x = 0;
    for (let i = 0; i < b.n; i++) {
      let code = b.heights[i]!;
      for (let j = 0; j < b.heights[i]!; j++) code = code * HASH_UNIT + b.cells[i * b.cap + j]!;
      let m = Math.imul(code ^ HASH_SEED, HASH_MUL_1);
      m ^= m >>> 13;
      m = Math.imul(m, HASH_MUL_2);
      m ^= m >>> 16;
      sum = (sum + m) | 0;
      x ^= m;
    }
    return (Math.imul(sum, HASH_SUM_MUL) ^ x) >>> 0;
  }

  private wasSeen(): boolean {
    const h = this.hash();
    for (let i = 0; i < this.seenCount; i++) if (this.seen[i] === h) return true;
    return false;
  }

  private remember(): void {
    if (this.seenCount < GreedyPlayer.SEEN) this.seen[this.seenCount++] = this.hash();
  }
}

/** Makes a level in one go (tests, tools and the menu preview). */
export function makeLevel(level: number, shop: Workshop = new Workshop()): Level {
  return makeShape(shapeFor(level), shop);
}

/** Makes a level of a given shape in one go. */
export function makeShape(shape: Shape, shop: Workshop = new Workshop()): Level {
  const job = new LevelJob(shape, shop);
  for (;;) {
    const done = job.step(ONE_GO);
    if (done) return done;
  }
}
