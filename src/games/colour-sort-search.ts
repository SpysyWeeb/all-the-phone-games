// Unmix: the search. It finds a way to finish a board, or proves there is
// none, a slice at a time, with all its memory allocated once. The level maker
// uses it to prove every level before it is shown (the solution found is the
// level's certificate) and the game uses it to know whether the board in play
// can still be finished. The forgiving check below proves that no sequence of
// taps can strand an opening level.
//
// Moves come from `moveAmount` in colour-sort-rules.ts, the one statement of
// the rule. On top of it the search skips moves that cannot change its answer:
// a move into any empty column but the first (empty columns are alike), and a
// pointless move (a one-colour column into an empty one).

import {
  MAX_CAP,
  MAX_COLUMNS,
  applyMove,
  copyBoard,
  isPointless,
  isSolved,
  moveAmount,
  newBoard,
  topRun,
} from "./colour-sort-rules.ts";
import type { Board } from "./colour-sort-rules.ts";

/** A move is coded `s * MOVE_BASE + d` (in certificates, saves and the search's stacks). */
export const MOVE_BASE = 16;
/** Most moves out of one position: every ordered pair of columns. */
const MAX_MOVES = MAX_COLUMNS * (MAX_COLUMNS - 1);
/** Bits per unit in a column's code inside a position key (colours 1..9 fit in 4). */
const UNIT_BITS = 4;
/** FNV-1a 32-bit offset basis and prime, for hashing position keys. */
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/**
 * Move order in the search (lower is tried first): a whole band onto its
 * colour, part of a band onto its colour, a move into the first empty column;
 * and FINISH_BONUS less when the move finishes a column.
 */
const SCORE_WHOLE = -4;
const SCORE_PART = -2;
const SCORE_EMPTY = 0;
const FINISH_BONUS = -3;
/** Sort key = (score + SCORE_BIAS) * ORDER_SPAN + generation index: positive, and ties keep generation order. */
const SCORE_BIAS = 8;
const ORDER_SPAN = 256;

/** Moves the forgiving check may record per position allowed (the move store is `limit * EDGES_PER`). */
export const EDGES_PER = 12;
/** Bytes one stored position takes in the forgiving check: every cell, then every height. */
const STORED_SIZE = MAX_COLUMNS * MAX_CAP + MAX_COLUMNS;

/**
 * Exact keys of positions up to swapping columns: the sorted list of column
 * codes (4 bits per unit, bottom unit lowest; at most 20 bits). Open
 * addressing with a stamp per slot, so starting again never clears memory.
 */
class PositionSet {
  readonly limit: number;
  /** Positions stored since the last clear; their ids are 0..count-1. */
  count = 0;
  private readonly keys: Uint32Array;
  private readonly slots: Int32Array;
  private readonly slotStamp: Int32Array;
  private readonly mask: number;
  private stamp = 0;
  /** The key being built (reused). */
  private readonly key = new Uint32Array(MAX_COLUMNS);

  constructor(limit: number) {
    this.limit = limit;
    let size = 1;
    while (size < limit * 2) size *= 2;
    this.mask = size - 1;
    this.keys = new Uint32Array(limit * MAX_COLUMNS);
    this.slots = new Int32Array(size);
    this.slotStamp = new Int32Array(size);
  }

  clear(): void {
    this.stamp++;
    this.count = 0;
  }

  /** Bytes held by the typed arrays. */
  get bytes(): number {
    return this.keys.byteLength + this.slots.byteLength + this.slotStamp.byteLength + this.key.byteLength;
  }

  /**
   * The id of this position: an existing id, or a new id (>= the count before
   * the call) if it was not there. Returns -1 when it is new and the set is full.
   */
  idOf(b: Board): number {
    const n = b.n;
    const cap = b.cap;
    const key = this.key;
    // Column codes, insertion-sorted as they are made.
    for (let i = 0; i < n; i++) {
      let code = 0;
      const h = b.heights[i]!;
      for (let j = 0; j < h; j++) code |= b.cells[i * cap + j]! << (UNIT_BITS * j);
      let p = i;
      while (p > 0 && key[p - 1]! > code) {
        key[p] = key[p - 1]!;
        p--;
      }
      key[p] = code;
    }
    let hash = FNV_OFFSET | 0;
    for (let i = 0; i < n; i++) {
      hash = Math.imul(hash ^ key[i]!, FNV_PRIME);
      hash ^= hash >>> 15;
    }
    let slot = hash & this.mask;
    for (;;) {
      if (this.slotStamp[slot] !== this.stamp) break;
      const entry = this.slots[slot]!;
      let same = true;
      for (let i = 0; i < n; i++) {
        if (this.keys[entry * MAX_COLUMNS + i] !== key[i]) {
          same = false;
          break;
        }
      }
      if (same) return entry;
      slot = (slot + 1) & this.mask;
    }
    if (this.count >= this.limit) return -1;
    const entry = this.count++;
    for (let i = 0; i < n; i++) this.keys[entry * MAX_COLUMNS + i] = key[i]!;
    this.slotStamp[slot] = this.stamp;
    this.slots[slot] = entry;
    return entry;
  }
}

export type SearchStatus = "idle" | "pending" | "solved" | "unsolvable" | "unknown";

/**
 * Depth-first search for a way to finish. `start` then `step(slice)` until
 * the status is no longer "pending"; the result never depends on the slicing.
 * "solved": `path` holds a solution. "unsolvable": every position reachable
 * from the start was visited and none is solved (a proof). "unknown": the
 * position limit or the depth limit was reached first (nothing is claimed).
 */
export class Search {
  readonly limit: number;
  readonly maxDepth: number;
  status: SearchStatus = "idle";
  /** Positions visited by the current search, the start included: its unit of work. */
  visited = 0;
  /** The solution as move codes, path[0..pathLength), when solved. */
  readonly path: Uint16Array;
  pathLength = 0;

  private readonly set: PositionSet;
  /** The board walked in place: moves are applied going down and taken back coming up. */
  private readonly board: Board = newBoard(MAX_COLUMNS, MAX_CAP);
  private stateLimit = 0;
  /** A branch was cut by the depth limit, so "unsolvable" can no longer be claimed. */
  private truncated = false;
  /** Per depth: the ordered moves out of that position, how many, and which is next. */
  private readonly moves: Uint16Array;
  private readonly moveCount: Uint16Array;
  private readonly moveIndex: Uint16Array;
  /** Per depth: the move taken and the units it carried (to take it back). */
  private readonly taken: Uint16Array;
  private readonly takenAmount: Uint8Array;
  private readonly order = new Int32Array(MAX_MOVES);
  private readonly scratch = new Uint16Array(MAX_MOVES);
  private depth = 0;

  constructor(limit: number, maxDepth: number) {
    this.limit = limit;
    this.maxDepth = maxDepth;
    this.set = new PositionSet(limit);
    this.moves = new Uint16Array(maxDepth * MAX_MOVES);
    this.moveCount = new Uint16Array(maxDepth);
    this.moveIndex = new Uint16Array(maxDepth);
    this.taken = new Uint16Array(maxDepth);
    this.takenAmount = new Uint8Array(maxDepth);
    this.path = new Uint16Array(maxDepth);
  }

  /** Bytes held by the typed arrays. */
  get bytes(): number {
    return (
      this.set.bytes +
      this.board.cells.byteLength +
      this.board.heights.byteLength +
      this.moves.byteLength +
      this.moveCount.byteLength +
      this.moveIndex.byteLength +
      this.taken.byteLength +
      this.takenAmount.byteLength +
      this.order.byteLength +
      this.scratch.byteLength +
      this.path.byteLength
    );
  }

  /** Begins a search from `from` (copied) that visits at most `stateLimit` positions. */
  start(from: Board, stateLimit = this.limit): void {
    copyBoard(from, this.board);
    this.stateLimit = Math.min(stateLimit, this.limit);
    this.truncated = false;
    this.set.clear();
    this.set.idOf(this.board);
    this.visited = 1;
    this.pathLength = 0;
    this.depth = 0;
    if (isSolved(this.board)) {
      this.status = "solved";
      return;
    }
    this.status = "pending";
    this.pushFrame();
  }

  /** Visits at most `slice` new positions. */
  step(slice: number): SearchStatus {
    if (this.status !== "pending") return this.status;
    const b = this.board;
    let used = 0;
    while (this.depth > 0) {
      const f = this.depth - 1;
      if (this.moveIndex[f]! >= this.moveCount[f]!) {
        // Every move out of this position tried: go back up.
        this.depth--;
        if (this.depth > 0) this.undo(this.depth - 1);
        continue;
      }
      if (used >= slice) return this.status;
      if (this.visited >= this.stateLimit) {
        this.status = "unknown";
        return this.status;
      }
      const move = this.moves[f * MAX_MOVES + this.moveIndex[f]!]!;
      this.moveIndex[f] = this.moveIndex[f]! + 1;
      const s = (move / MOVE_BASE) | 0;
      const d = move % MOVE_BASE;
      const amount = moveAmount(b, s, d);
      applyMove(b, s, d, amount);
      const before = this.set.count;
      const id = this.set.idOf(b);
      if (id < 0) {
        // Cannot happen while visited < stateLimit <= limit; never claim anything if it does.
        applyMove(b, d, s, amount);
        this.status = "unknown";
        return this.status;
      }
      if (id < before) {
        // Seen before (perhaps with columns in another order).
        applyMove(b, d, s, amount);
        continue;
      }
      this.visited++;
      used++;
      this.taken[f] = move;
      this.takenAmount[f] = amount;
      if (isSolved(b)) {
        for (let i = 0; i <= f; i++) this.path[i] = this.taken[i]!;
        this.pathLength = f + 1;
        this.status = "solved";
        return this.status;
      }
      if (this.depth >= this.maxDepth) {
        // Not explored below here, so "every position visited" can no longer be claimed.
        this.truncated = true;
        applyMove(b, d, s, amount);
        continue;
      }
      this.pushFrame();
    }
    this.status = this.truncated ? "unknown" : "unsolvable";
    return this.status;
  }

  /** Takes back the move made at depth f. */
  private undo(f: number): void {
    const move = this.taken[f]!;
    applyMove(this.board, move % MOVE_BASE, (move / MOVE_BASE) | 0, this.takenAmount[f]!);
  }

  // The moves out of the current position, best first: a move that finishes a
  // column, then a whole band onto its colour, then part of a band onto its
  // colour, then a move into the first empty column. Ties keep the order they
  // were generated in, so the order is fixed.
  private pushFrame(): void {
    const b = this.board;
    const f = this.depth;
    const n = b.n;
    let firstEmpty = -1;
    for (let i = 0; i < n; i++) {
      if (b.heights[i] === 0) {
        firstEmpty = i;
        break;
      }
    }
    let count = 0;
    for (let s = 0; s < n; s++) {
      for (let d = 0; d < n; d++) {
        const amount = moveAmount(b, s, d);
        if (amount === 0) continue;
        const hd = b.heights[d]!;
        let score: number;
        if (hd === 0) {
          if (d !== firstEmpty || isPointless(b, s, d)) continue;
          score = SCORE_EMPTY;
        } else {
          score = amount === topRun(b, s) ? SCORE_WHOLE : SCORE_PART;
          if (hd + amount === b.cap && topRun(b, d) === hd) score += FINISH_BONUS;
        }
        this.order[count] = (score + SCORE_BIAS) * ORDER_SPAN + count;
        this.moves[f * MAX_MOVES + count] = s * MOVE_BASE + d;
        count++;
      }
    }
    // Insertion sort of at most MAX_MOVES keys.
    for (let i = 1; i < count; i++) {
      const v = this.order[i]!;
      let j = i - 1;
      while (j >= 0 && this.order[j]! > v) {
        this.order[j + 1] = this.order[j]!;
        j--;
      }
      this.order[j + 1] = v;
    }
    const base = f * MAX_MOVES;
    for (let i = 0; i < count; i++) this.scratch[i] = this.moves[base + (this.order[i]! % ORDER_SPAN)]!;
    for (let i = 0; i < count; i++) this.moves[base + i] = this.scratch[i]!;
    this.moveCount[f] = count;
    this.moveIndex[f] = 0;
    this.depth = f + 1;
  }
}

// ---------------------------------------------------------------- forgiving check

export type ForgivingStatus = "idle" | "pending" | "forgiving" | "strandable" | "too big";

/**
 * Proves, a slice at a time, that every position reachable from a board can
 * still be finished, so that no sequence of taps can strand it. Forward:
 * every reachable position (up to swapping columns) is found and its useful
 * moves recorded. Backward: from the solved positions, walk the moves in
 * reverse; any position not reached cannot be finished. "too big" when there
 * are more than `limit` positions or `limit * EDGES_PER` moves. Only the
 * opening levels use it (small boards).
 * One unit of work: one move tried while expanding a position (a position is
 * expanded whole, so a call may run over its budget by one position's moves),
 * or one position walked back.
 */
export class ForgivingCheck {
  readonly limit: number;
  status: ForgivingStatus = "idle";
  /** Positions found. */
  positions = 0;
  /** Units the last step used: moves tried while expanding (a position is expanded whole) and positions walked back. */
  lastUsed = 0;

  private readonly set: PositionSet;
  /** Every position found, STORED_SIZE bytes each, by id. */
  private readonly stored: Uint8Array;
  /** The moves found, grouped by the position they leave: edgeTo[edgeStart[id] .. edgeStart[id + 1]). */
  private readonly edgeTo: Int32Array;
  private readonly edgeStart: Int32Array;
  /** The same moves grouped by the position they reach (made by beginBackward). */
  private readonly reverse: Int32Array;
  private readonly reverseStart: Int32Array;
  /** 1 for a position known to reach a solved one. */
  private readonly good: Uint8Array;
  private readonly queue: Int32Array;
  private readonly board: Board = newBoard(MAX_COLUMNS, MAX_CAP);
  private edges = 0;
  private expanded = 0;
  /** False while finding positions, true while walking back. */
  private backward = false;
  private head = 0;
  private tail = 0;

  constructor(limit: number) {
    this.limit = limit;
    this.set = new PositionSet(limit);
    this.stored = new Uint8Array(limit * STORED_SIZE);
    this.edgeTo = new Int32Array(limit * EDGES_PER);
    this.edgeStart = new Int32Array(limit + 1);
    this.reverse = new Int32Array(limit * EDGES_PER);
    this.reverseStart = new Int32Array(limit + 1);
    this.good = new Uint8Array(limit);
    this.queue = new Int32Array(limit);
  }

  /** Bytes held by the typed arrays. */
  get bytes(): number {
    return (
      this.set.bytes +
      this.stored.byteLength +
      this.edgeTo.byteLength +
      this.edgeStart.byteLength +
      this.reverse.byteLength +
      this.reverseStart.byteLength +
      this.good.byteLength +
      this.queue.byteLength +
      this.board.cells.byteLength +
      this.board.heights.byteLength
    );
  }

  start(from: Board): void {
    copyBoard(from, this.board);
    this.set.clear();
    this.set.idOf(this.board);
    this.store(0);
    this.positions = 1;
    this.edges = 0;
    this.expanded = 0;
    this.backward = false;
    this.head = 0;
    this.tail = 0;
    this.status = "pending";
  }

  step(budget: number): ForgivingStatus {
    this.lastUsed = 0;
    if (this.status !== "pending") return this.status;
    const b = this.board;
    let left = budget;
    while (left > 0) {
      left--;
      this.lastUsed++;
      if (!this.backward) {
        if (this.expanded === this.set.count) {
          this.beginBackward();
          continue;
        }
        const id = this.expanded++;
        this.load(id);
        this.edgeStart[id] = this.edges;
        this.good[id] = isSolved(b) ? 1 : 0;
        for (let s = 0; s < b.n; s++) {
          for (let d = 0; d < b.n; d++) {
            const amount = moveAmount(b, s, d);
            if (amount === 0 || isPointless(b, s, d)) continue;
            left--;
            this.lastUsed++;
            applyMove(b, s, d, amount);
            const before = this.set.count;
            const to = this.set.idOf(b);
            if (to < 0 || this.edges >= this.edgeTo.length) return (this.status = "too big");
            if (to >= before) this.store(to);
            this.edgeTo[this.edges++] = to;
            applyMove(b, d, s, amount);
          }
        }
        this.positions = this.set.count;
      } else {
        if (this.head === this.tail) {
          for (let id = 0; id < this.set.count; id++) if (!this.good[id]) return (this.status = "strandable");
          return (this.status = "forgiving");
        }
        const id = this.queue[this.head++]!;
        for (let e = this.reverseStart[id]!; e < this.reverseStart[id + 1]!; e++) {
          const from = this.reverse[e]!;
          if (!this.good[from]) {
            this.good[from] = 1;
            this.queue[this.tail++] = from;
          }
        }
      }
    }
    return this.status;
  }

  // Reverses the recorded moves (a counting sort by target), all in place, and
  // queues the solved positions to walk back from.
  private beginBackward(): void {
    const count = this.set.count;
    this.edgeStart[count] = this.edges;
    const start = this.reverseStart;
    start.fill(0, 0, count + 1);
    for (let e = 0; e < this.edges; e++) start[this.edgeTo[e]! + 1] = start[this.edgeTo[e]! + 1]! + 1;
    for (let i = 0; i < count; i++) start[i + 1] = start[i + 1]! + start[i]!;
    // The queue serves as the fill cursor first; the solved positions are marked in good[].
    const cursor = this.queue;
    for (let i = 0; i < count; i++) cursor[i] = start[i]!;
    for (let id = 0; id < count; id++) {
      for (let e = this.edgeStart[id]!; e < this.edgeStart[id + 1]!; e++) {
        const to = this.edgeTo[e]!;
        this.reverse[cursor[to]!] = id;
        cursor[to] = cursor[to]! + 1;
      }
    }
    this.head = 0;
    this.tail = 0;
    for (let id = 0; id < count; id++) if (this.good[id]) this.queue[this.tail++] = id;
    this.backward = true;
  }

  /** Copies the working board into the store as position `id` (element by element: no views made). */
  private store(id: number): void {
    const at = id * STORED_SIZE;
    const cells = MAX_COLUMNS * MAX_CAP;
    for (let i = 0; i < cells; i++) this.stored[at + i] = this.board.cells[i]!;
    for (let i = 0; i < MAX_COLUMNS; i++) this.stored[at + cells + i] = this.board.heights[i]!;
  }

  /** Copies position `id` from the store into the working board. */
  private load(id: number): void {
    const at = id * STORED_SIZE;
    const cells = MAX_COLUMNS * MAX_CAP;
    for (let i = 0; i < cells; i++) this.board.cells[i] = this.stored[at + i]!;
    for (let i = 0; i < MAX_COLUMNS; i++) this.board.heights[i] = this.stored[at + cells + i]!;
  }
}
