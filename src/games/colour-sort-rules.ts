// Unmix: the rules of play, the board, and the random numbers. No drawing and
// no shell. The screen, the search and the level maker all use `moveAmount`
// below, the one statement of the move rule.
//
// A board is `n` columns of equal capacity `cap`. Column i holds
// cells[i*cap .. i*cap + heights[i]), bottom first; colours are 1..9, 0 is an
// empty place. Every colour has exactly `cap` units on the board.
//
// A move takes the top band of one column (every unit of the top colour that
// sits together at the top) and puts as much of it as fits onto another column
// that is empty or has the same colour on top; the rest stays (a partial
// move). A column full of one colour is finished: it can no longer be moved
// from, and nothing can land on it because it is full. The level is solved
// when every column is empty or finished.

/** Most columns any level uses (two rows of at most five). */
export const MAX_COLUMNS = 10;
/** Most units a column holds. */
export const MAX_CAP = 5;
/** Most colours any level uses; each has its own mark as well as its hue. */
export const MAX_COLOURS = 9;

/** FNV-1a 32-bit offset basis and prime (the board fingerprint kept in saves). */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
/** Character codes in boardText: the column end and the digit 0. */
const CHAR_DOT = 46;
const CHAR_ZERO = 48;
/** mulberry32's increment per number drawn. */
const MULBERRY_STEP = 0x6d2b79f5;
/** 2^32: dividing a 32-bit draw by it gives a fraction in [0, 1). */
const TWO_POW_32 = 4294967296;

export interface Board {
  /** Columns in use. */
  n: number;
  /** Units each column holds when full. */
  cap: number;
  /** Always MAX_COLUMNS * MAX_CAP long; only the first n * cap are used. */
  cells: Uint8Array;
  /** Always MAX_COLUMNS long; only the first n are used. */
  heights: Uint8Array;
}

/** An empty board of the given shape, with room for the largest shape (so it can be reused for any level). */
export function newBoard(n: number, cap: number): Board {
  return { n, cap, cells: new Uint8Array(MAX_COLUMNS * MAX_CAP), heights: new Uint8Array(MAX_COLUMNS) };
}

export function copyBoard(from: Board, to: Board): void {
  to.n = from.n;
  to.cap = from.cap;
  to.cells.set(from.cells);
  to.heights.set(from.heights);
}

export function sameBoard(a: Board, b: Board): boolean {
  if (a.n !== b.n || a.cap !== b.cap) return false;
  for (let i = 0; i < a.n; i++) if (a.heights[i] !== b.heights[i]) return false;
  for (let i = 0; i < a.n * a.cap; i++) if (a.cells[i] !== b.cells[i]) return false;
  return true;
}

/** The colour on top of column i, or 0 when it is empty. */
export function topColour(b: Board, i: number): number {
  const h = b.heights[i]!;
  return h === 0 ? 0 : b.cells[i * b.cap + h - 1]!;
}

/** Units in the top band (the top colour's units that sit together at the top). */
export function topRun(b: Board, i: number): number {
  const h = b.heights[i]!;
  if (h === 0) return 0;
  const base = i * b.cap;
  const colour = b.cells[base + h - 1]!;
  let run = 1;
  while (run < h && b.cells[base + h - 1 - run] === colour) run++;
  return run;
}

/** Full of one colour: sealed, and never moved from again. */
export function isFinished(b: Board, i: number): boolean {
  return b.heights[i] === b.cap && topRun(b, i) === b.cap;
}

/** A column the player can pick up: it holds something and is not finished. */
export function canLift(b: Board, i: number): boolean {
  return b.heights[i]! > 0 && !isFinished(b, i);
}

/**
 * THE move rule. How many units a move from column s to column d carries, or
 * 0 if the move is not allowed. Allowed when s and d are different columns of
 * this board, s can be picked up, d has room, and d is empty or has the same
 * colour on top. It carries the whole top band of s, or as much as fits.
 */
export function moveAmount(b: Board, s: number, d: number): number {
  if (s === d || s < 0 || d < 0 || s >= b.n || d >= b.n) return 0;
  if (!canLift(b, s)) return 0;
  const hd = b.heights[d]!;
  if (hd === b.cap) return 0;
  if (hd !== 0 && b.cells[d * b.cap + hd - 1] !== topColour(b, s)) return 0;
  return Math.min(topRun(b, s), b.cap - hd);
}

/**
 * Moves `amount` units from the top of s to the top of d. The caller has the
 * amount from moveAmount; called with s and d swapped and the same amount it
 * takes the move back exactly (the search and undo rely on that).
 */
export function applyMove(b: Board, s: number, d: number, amount: number): void {
  const cap = b.cap;
  for (let u = 0; u < amount; u++) {
    const hs = b.heights[s]! - 1;
    const colour = b.cells[s * cap + hs]!;
    b.cells[s * cap + hs] = 0;
    b.heights[s] = hs;
    const hd = b.heights[d]!;
    b.cells[d * cap + hd] = colour;
    b.heights[d] = hd + 1;
  }
}

/**
 * A legal move that changes nothing that matters: a column holding one colour
 * moved whole into an empty column (the same position with two columns swapped).
 */
export function isPointless(b: Board, s: number, d: number): boolean {
  return b.heights[d] === 0 && topRun(b, s) === b.heights[s];
}

/** Every column is empty or finished. */
export function isSolved(b: Board): boolean {
  for (let i = 0; i < b.n; i++) if (b.heights[i] !== 0 && !isFinished(b, i)) return false;
  return true;
}

/** True if some legal move is not pointless. Without one, an unsolved board can never be finished. */
export function hasUsefulMove(b: Board): boolean {
  for (let s = 0; s < b.n; s++) {
    for (let d = 0; d < b.n; d++) if (moveAmount(b, s, d) > 0 && !isPointless(b, s, d)) return true;
  }
  return false;
}

/** Bands of one colour over all columns. Bands minus colours is a lower bound on the moves left. */
export function bandsTotal(b: Board): number {
  let bands = 0;
  for (let i = 0; i < b.n; i++) {
    const h = b.heights[i]!;
    if (h === 0) continue;
    bands++;
    for (let j = 1; j < h; j++) if (b.cells[i * b.cap + j] !== b.cells[i * b.cap + j - 1]) bands++;
  }
  return bands;
}

/** The board as text, one group of digits per column, bottom first, each ended by "." (for saves and tests). */
export function boardText(b: Board): string {
  let out = "";
  for (let i = 0; i < b.n; i++) {
    for (let j = 0; j < b.heights[i]!; j++) out += String(b.cells[i * b.cap + j]!);
    out += ".";
  }
  return out;
}

/** Units of each colour counted while reading a board back (reused). */
const parseCount = new Uint8Array(MAX_COLOURS + 1);

/**
 * Reads boardText back into `into` (shape n x cap with `colours` colours).
 * Returns false, leaving `into` unspecified, unless the text is a well-formed
 * board of that shape holding exactly `cap` units of each colour. Never
 * throws, whatever `text` is (it may come from an old or damaged save).
 */
export function parseBoard(text: unknown, n: number, cap: number, colours: number, into: Board): boolean {
  if (typeof text !== "string" || text.length > n * (cap + 1)) return false;
  if (n < 1 || n > MAX_COLUMNS || cap < 1 || cap > MAX_CAP || colours > MAX_COLOURS) return false;
  into.n = n;
  into.cap = cap;
  into.cells.fill(0);
  into.heights.fill(0);
  parseCount.fill(0);
  let column = 0;
  let height = 0;
  for (let p = 0; p < text.length; p++) {
    const ch = text.charCodeAt(p);
    if (ch === CHAR_DOT) {
      if (column >= n) return false;
      into.heights[column] = height;
      column++;
      height = 0;
      continue;
    }
    const colour = ch - CHAR_ZERO;
    if (colour < 1 || colour > colours || height >= cap || column >= n) return false;
    into.cells[column * cap + height] = colour;
    parseCount[colour] = parseCount[colour]! + 1;
    height++;
  }
  if (column !== n || height !== 0) return false;
  for (let c = 1; c <= colours; c++) if (parseCount[c] !== cap) return false;
  return true;
}

/** FNV-1a over the board's shape and cells, as 8 hex digits: the fingerprint of a level's start in saves. */
export function boardFingerprint(b: Board): string {
  let hash = FNV_OFFSET | 0;
  hash = Math.imul(hash ^ b.n, FNV_PRIME);
  hash = Math.imul(hash ^ b.cap, FNV_PRIME);
  for (let i = 0; i < b.n; i++) {
    hash = Math.imul(hash ^ b.heights[i]!, FNV_PRIME);
    for (let j = 0; j < b.cap; j++) hash = Math.imul(hash ^ b.cells[i * b.cap + j]!, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

// ---------------------------------------------------------------- random numbers

/**
 * mulberry32 made of integer steps only: the same numbers on every JavaScript
 * engine. Levels depend on these numbers, so this must never change without
 * GEN_VERSION changing too.
 */
export class Rng {
  private a: number;
  constructor(seed: number) {
    this.a = seed | 0;
  }
  /** Starts the stream again from another seed (so one instance can be reused). */
  reseed(seed: number): void {
    this.a = seed | 0;
  }
  u32(): number {
    this.a = (this.a + MULBERRY_STEP) | 0;
    let t = Math.imul(this.a ^ (this.a >>> 15), 1 | this.a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }
  /** A whole number in [0, n) for n below 2^21: the product is below 2^53 and dividing by 2^32 is exact. */
  int(n: number): number {
    return Math.floor((this.u32() * n) / TWO_POW_32);
  }
}

/** A seed for one purpose (salt) of one level, mixed with integer operations only (murmur3 finaliser). */
export function seedFor(level: number, salt: number): number {
  let x = Math.imul((level | 0) ^ 0x2545f491, 0x85ebca6b) ^ Math.imul((salt | 0) + 0x5bd1e995, 0xc2b2ae35);
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x | 0;
}
