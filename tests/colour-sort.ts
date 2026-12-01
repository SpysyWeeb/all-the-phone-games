// Test for Unmix (game id colour-sort).
//
// Proves, without trusting the game's own search: every level checked can be
// solved (its certificate is replayed by a checker written here from the
// rules, sharing no code with the game); the search agrees with a plain
// exhaustive search; the levels are pinned by a digest; the opening levels
// cannot be stranded; the level curve keeps its promises (board limits,
// proven solution lengths, variety, rhythm, thought, breathers that are
// puzzles, a gentle opening); the dead-end check and the stuck message are
// right; random tapping never breaks a rule or drops a move; undo, restart
// and saved progress return exactly what they should; the layout fits every
// board at three sizes; the work per call is bounded (counted in units) and
// level making survives a failure; the picture on screen always equals a full
// draw, through resets, lost pictures and shell screens; the menu picture is a
// puzzle in progress and is staged without reading or writing any storage.
// Run with `--report` to print the numbers.

import { colourSort, createColourSort, INK, MAX_HISTORY, MAX_LEVEL, STUCK_REVEAL_MOVES } from "../src/games/colour-sort.ts";
import type { ColourSortGame } from "../src/games/colour-sort.ts";
import { GEN_VERSION, LevelJob, SEARCH_DEPTH, Workshop, fallbackLevel, kindFor, makeLevel, shapeFor, PLATEAU } from "../src/games/colour-sort-levels.ts";
import type { Level } from "../src/games/colour-sort-levels.ts";
import { Search } from "../src/games/colour-sort-search.ts";
import { moveAmount, newBoard } from "../src/games/colour-sort-rules.ts";
import { addMark, layoutFor, BAR_BOTTOM, BAR_H, COLOURS, HEAD, LIFT, MARKS } from "../src/games/colour-sort-look.ts";
import type { Mark } from "../src/games/colour-sort-look.ts";
import { stagePreview } from "../src/shell/preview.ts";
import { STEP, checker, report, seeded, session, stubContext } from "./support/harness.ts";

declare const process: { argv: string[]; exit(code: number): never };

const check = checker("Unmix test");
/** The shipped reveal delay (spec 6.5); the rule below is checked against this number, not the game's constant. */
const REVEAL = 2;
const SIZES: [number, number][] = [
  [360, 640],
  [390, 844],
  [430, 930],
];
/** The work budgets of spec 10.4, pinned here: the bounded-work check holds the game to these numbers, not to its own constants. */
const CREATE_BUDGET = 150;
/** Time ceilings for one call (fastest of identical runs): direction 11 asks about 1.6 ms; the clean worst is about 0.5 ms. */
const CALL_CEILING_MS = 3;
const CREATE_CEILING_MS = 10;
const GEN_BUDGET = 150;
/** Level making in one frame while the player waits for the level (no board shown, nothing else runs; review round 3). */
const WAIT_BUDGET = 300;
const DETECT_BUDGET = 150;
/** Plateau levels whose shortest solution the test proves by its own A* (about 0.1 s each). */
const SHORTEST_SAMPLE = 40;
/** Golden digest of levels 1 to 3000 (spec section 3.9). Changing the level maker changes it (and GEN_VERSION must change too). */
const GOLDEN_3000 = "de4b4651";
/** The level maker's version that made the levels of GOLDEN_3000 (kept in saves): pinned with the digest, change both together. */
const GOLDEN_GEN_VERSION = 1;

// ---------------------------------------------------------------- an independent checker (shares no code with the game)

type Cols = number[][];

function colsOf(lv: Level): Cols {
  const cols: Cols = [];
  for (let i = 0; i < lv.start.n; i++) {
    const c: number[] = [];
    for (let j = 0; j < lv.start.heights[i]!; j++) c.push(lv.start.cells[i * lv.start.cap + j]!);
    cols.push(c);
  }
  return cols;
}

function parseText(text: string): Cols {
  return text.split(".").slice(0, -1).map((p) => [...p].map(Number));
}

function textOf(cols: Cols): string {
  return cols.map((c) => c.join("") + ".").join("");
}

function run(c: number[]): number {
  if (!c.length) return 0;
  let r = 1;
  while (r < c.length && c[c.length - 1 - r] === c[c.length - 1]) r++;
  return r;
}

function done(c: number[], cap: number): boolean {
  return c.length === cap && run(c) === cap;
}

/** How many units the rules let move from s to d (0 = not allowed). */
function legal(cols: Cols, cap: number, s: number, d: number): number {
  if (s === d || s < 0 || d < 0 || s >= cols.length || d >= cols.length) return 0;
  const a = cols[s]!;
  const b = cols[d]!;
  if (a.length === 0 || done(a, cap) || b.length >= cap) return 0;
  if (b.length > 0 && b[b.length - 1] !== a[a.length - 1]) return 0;
  return Math.min(run(a), cap - b.length);
}

function moved(cols: Cols, s: number, d: number, n: number): Cols {
  const out = cols.map((c) => c.slice());
  for (let i = 0; i < n; i++) out[d]!.push(out[s]!.pop()!);
  return out;
}

function isDone(cols: Cols, cap: number): boolean {
  return cols.every((c) => c.length === 0 || done(c, cap));
}

function keyOf(cols: Cols): string {
  return cols
    .map((c) => c.join(""))
    .sort()
    .join("|");
}

/** Every position reachable from `cols` (plain breadth-first, no pruning), or null if more than `limit`. */
function everything(cols: Cols, cap: number, limit: number): Map<string, Cols> | null {
  const seen = new Map<string, Cols>([[keyOf(cols), cols]]);
  const queue = [cols];
  while (queue.length) {
    const c = queue.shift()!;
    for (let s = 0; s < c.length; s++) {
      for (let d = 0; d < c.length; d++) {
        const n = legal(c, cap, s, d);
        if (!n) continue;
        const next = moved(c, s, d, n);
        const k = keyOf(next);
        if (seen.has(k)) continue;
        if (seen.size >= limit) return null;
        seen.set(k, next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** Which reachable positions can still be finished (walked back from the solved ones). */
function finishable(all: Map<string, Cols>, cap: number): Set<string> {
  const back = new Map<string, string[]>();
  const good = new Set<string>();
  const queue: string[] = [];
  for (const [k, c] of all) {
    if (isDone(c, cap)) {
      good.add(k);
      queue.push(k);
    }
    for (let s = 0; s < c.length; s++) {
      for (let d = 0; d < c.length; d++) {
        const n = legal(c, cap, s, d);
        if (!n) continue;
        const to = keyOf(moved(c, s, d, n));
        if (!back.has(to)) back.set(to, []);
        back.get(to)!.push(k);
      }
    }
  }
  while (queue.length) {
    const k = queue.pop()!;
    for (const from of back.get(k) ?? []) {
      if (!good.has(from)) {
        good.add(from);
        queue.push(from);
      }
    }
  }
  return good;
}

/** Exact "can it be finished?" by plain depth-first search with memory; null past the limit. */
function canFinish(cols: Cols, cap: number, memo: Map<string, boolean>, limit = 300000): boolean | null {
  const k0 = keyOf(cols);
  if (memo.has(k0)) return memo.get(k0)!;
  const seen = new Set([k0]);
  const stack = [cols];
  let n = 0;
  while (stack.length) {
    const c = stack.pop()!;
    if (isDone(c, cap)) {
      memo.set(k0, true);
      return true;
    }
    if (++n > limit) return null;
    for (let s = 0; s < c.length; s++) {
      for (let d = 0; d < c.length; d++) {
        const a = legal(c, cap, s, d);
        if (!a) continue;
        const next = moved(c, s, d, a);
        const k = keyOf(next);
        if (memo.get(k) === true) {
          memo.set(k0, true);
          return true;
        }
        if (seen.has(k) || memo.get(k) === false) continue;
        seen.add(k);
        stack.push(next);
      }
    }
  }
  for (const k of seen) memo.set(k, false);
  return false;
}

/** Some legal move that is not a one-colour column moved whole into an empty one. */
function hasUseful(cols: Cols, cap: number): boolean {
  for (let s = 0; s < cols.length; s++) {
    for (let d = 0; d < cols.length; d++) {
      if (!legal(cols, cap, s, d)) continue;
      if (cols[d]!.length === 0 && run(cols[s]!) === cols[s]!.length) continue;
      return true;
    }
  }
  return false;
}

function replays(cols: Cols, cap: number, solution: number[]): boolean {
  let c = cols;
  for (const code of solution) {
    const s = Math.floor(code / 16);
    const d = code % 16;
    const n = legal(c, cap, s, d);
    if (!n) return false;
    c = moved(c, s, d, n);
  }
  return isDone(c, cap);
}

function wellFormed(lv: Level): boolean {
  const { colours, cap, columns } = lv.shape;
  const cols = colsOf(lv);
  if (cols.length !== columns || columns > 10 || colours > 9 || cap < 3 || cap > 5) return false;
  const count = new Map<number, number>();
  for (const c of cols) {
    if (c.length > cap) return false;
    for (const x of c) count.set(x, (count.get(x) ?? 0) + 1);
  }
  if (count.size !== colours) return false;
  for (const [x, n] of count) if (x < 1 || x > colours || n !== cap) return false;
  return !isDone(cols, cap);
}

function fnv(text: string, hash = 0x811c9dc5): number {
  let h = hash | 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

function levelText(lv: Level): string {
  const s = lv.shape;
  return `${s.level}:${s.kind}:${s.colours}x${s.cap}:${s.columns}:${s.spare}:${textOf(colsOf(lv))}:${lv.solution.join(",")};`;
}

/** A seeded sample of `count` distinct levels in (from, to]. */
function sampleLevels(count: number, from: number, to: number, seed: number): number[] {
  const random = seeded(seed);
  const out = new Set<number>();
  while (out.size < count) out.add(from + 1 + Math.floor(random() * (to - from)));
  return [...out].sort((a, b) => a - b);
}

const time0 = performance.now();
/**
 * A hard ceiling on the whole file (spec 11, "stopping early"). A clean run takes about 13 s (25 s with the machine
 * saturated); a broken move rule makes every level try all its deals, and the file would otherwise run for tens of
 * minutes before printing. Past the ceiling the failures so far are printed and the file exits 1.
 */
const CEILING_S = 120;
/** A per-level loop that meets this many failures (fallbacks, malformed levels, certificates that do not replay) stops. */
const STOP_AFTER = 20;
function deadline(where: string): void {
  const s = (performance.now() - time0) / 1000;
  if (s <= CEILING_S) return;
  check.require(`stopped in ${where}: the file passed its ceiling of ${CEILING_S} s (${s.toFixed(1)} s; a clean run takes about 13 s)`, false);
  check.finish();
  process.exit(1);
}
const lap = (label: string) => {
  if (report) console.log(`  [${((performance.now() - time0) / 1000).toFixed(1)} s] ${label}`);
  deadline(`after ${label}`);
};

// ---------------------------------------------------------------- 0. The move rule itself, on fixed and random small boards
// A broken move rule makes level making slow (every deal searched under the
// wrong rule), so it is checked first, in milliseconds, and the file stops at
// once with the cases it got wrong.
{
  const boardOf = (cols: Cols, cap: number) => {
    const b = newBoard(cols.length, cap);
    cols.forEach((c, i) => {
      b.heights[i] = c.length;
      c.forEach((u, j) => (b.cells[i * cap + j] = u));
    });
    return b;
  };
  // Named cases: [board, cap, from, to, units the rules allow].
  const named: [string, number, number, number, number][] = [
    ["12.21..", 3, 0, 1, 0], // different colours on top: not allowed
    ["112.22..", 3, 0, 1, 1], // one unit onto its colour
    ["122.1..", 3, 0, 1, 0], // a band of 2 onto another colour
    ["122.12..", 3, 0, 1, 1], // partial move: room for one of the two
    ["1222.22..", 4, 0, 1, 2], // partial move: room for two of the three
    ["1222.122..", 4, 0, 1, 1], // as much as fits: one of three
    ["1222...", 4, 0, 1, 3], // the whole band into an empty column
    ["111.2..", 3, 0, 1, 0], // a finished column is locked
    ["12...", 3, 0, 0, 0], // not onto itself
    [".1..", 3, 0, 1, 0], // nothing to lift
    ["12.122.", 3, 0, 1, 0], // full destination, same colour on top
  ];
  const wrong: string[] = [];
  for (const [text, cap, s, d, want] of named) {
    const cols = parseText(text);
    const got = moveAmount(boardOf(cols, cap), s, d);
    if (got !== want || legal(cols, cap, s, d) !== want) wrongCase(text, cap, s, d, got, want);
  }
  // Random small boards, every pair of columns, against the checker above.
  const rnd = seeded(7);
  let pairs = 0;
  for (let t = 0; t < 3000 && wrong.length < 6; t++) {
    const cap = 2 + Math.floor(rnd() * 4);
    const n = 2 + Math.floor(rnd() * 5);
    const colours = 1 + Math.floor(rnd() * 3);
    const cols: Cols = [];
    for (let i = 0; i < n; i++) {
      const h = Math.floor(rnd() * (cap + 1));
      const c: number[] = [];
      for (let j = 0; j < h; j++) c.push(1 + Math.floor(rnd() * colours));
      cols.push(c);
    }
    const b = boardOf(cols, cap);
    for (let s = 0; s < n; s++) {
      for (let d = 0; d < n; d++) {
        pairs++;
        const got = moveAmount(b, s, d);
        const want = legal(cols, cap, s, d);
        if (got !== want) wrongCase(textOf(cols), cap, s, d, got, want);
      }
    }
  }
  function wrongCase(text: string, cap: number, s: number, d: number, got: number, want: number): void {
    if (wrong.length < 6) wrong.push(`${text} (cap ${cap}) ${s}->${d}: the game moves ${got}, the rules ${want}`);
  }
  check.require(`move rule on ${named.length} named boards and ${pairs} random pairs:${wrong.length ? " " + wrong.join("; ") : " agrees"}`, wrong.length === 0);
  if (wrong.length) {
    check.finish();
    process.exit(1);
  }
  if (report) console.log(`move rule: ${named.length} named cases and ${pairs} random pairs agree with the checker`);
}

// ---------------------------------------------------------------- 1. Every level checked has a certificate that replays

const shop = new Workshop();
const levels: Level[] = [];
/** False when section 1 stopped early; the sections that need every level 1-3000 are then skipped. */
let levelsComplete = true;
{
  let digest = 0x811c9dc5;
  let bad = 0;
  let failed = 0;
  let fallbacks = 0;
  let maxWork = 0;
  // Stops early (STOP_AFTER) when level making is broken: every later level would try all its deals.
  let stoppedAt = 0;
  for (let L = 1; L <= 3000; L++) {
    deadline(`section 1 at level ${L}`);
    const lv = makeLevel(L, shop);
    levels.push(lv);
    digest = fnv(levelText(lv), digest);
    maxWork = Math.max(maxWork, lv.work);
    if (lv.fallback) fallbacks++;
    if (L <= 1000) {
      if (!wellFormed(lv)) bad++;
      if (!replays(colsOf(lv), lv.shape.cap, lv.solution)) failed++;
    }
    if (bad + failed + fallbacks >= STOP_AFTER) {
      stoppedAt = L;
      break;
    }
  }
  const sample = sampleLevels(120, 3000, 20000, 20261201);
  for (const L of stoppedAt ? [] : sample) {
    deadline(`section 1 at level ${L}`);
    const lv = makeLevel(L, shop);
    if (!wellFormed(lv)) bad++;
    if (!replays(colsOf(lv), lv.shape.cap, lv.solution)) failed++;
    if (lv.fallback) fallbacks++;
    maxWork = Math.max(maxWork, lv.work);
    if (bad + failed + fallbacks >= STOP_AFTER) {
      stoppedAt = L;
      break;
    }
  }
  levelsComplete = stoppedAt === 0;
  check.require(`level making is broken: section 1 stopped after ${STOP_AFTER} failures, at level ${stoppedAt}; sections 3, 4, 5 and 5b skipped`, stoppedAt === 0);
  const hex = stoppedAt ? "not made" : digest.toString(16).padStart(8, "0");
  check.require(`levels 1-1000 and ${sample.length} sampled to 20000: ${bad} malformed`, bad === 0);
  check.require(`levels 1-1000 and ${sample.length} sampled to 20000: ${failed} certificates do not replay`, failed === 0);
  check.require(`${fallbacks} levels used the fallback board`, fallbacks === 0);
  check.between("most units of work any checked level took", maxWork, 1, 9000);
  check.require(`digest of levels 1-3000 is ${hex}, pinned ${GOLDEN_3000}`, hex === GOLDEN_3000);
  check.require(`GEN_VERSION is ${GEN_VERSION}, pinned ${GOLDEN_GEN_VERSION} with the digest`, GEN_VERSION === GOLDEN_GEN_VERSION);
  if (report) console.log(`digest 1-3000 ${hex}, most work ${maxWork}`);
  lap("1. certificates and digest");
}

// ---------------------------------------------------------------- 2. The search agrees with a plain exhaustive search

{
  const random = seeded(7);
  const search = new Search(20000, 400);
  const board = newBoard(10, 5);
  let solvable = 0;
  let unsolvable = 0;
  let disagree = 0;
  let badPath = 0;
  for (let t = 0; t < 2500; t++) {
    const k = 2 + Math.floor(random() * 3);
    const cap = 2 + Math.floor(random() * 3);
    const empty = 1 + Math.floor(random() * 2);
    const units: number[] = [];
    for (let c = 1; c <= k; c++) for (let j = 0; j < cap; j++) units.push(c);
    for (let i = units.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [units[i], units[j]] = [units[j]!, units[i]!];
    }
    // Spread the units over all columns, any height.
    const n = k + empty;
    const cols: Cols = [];
    for (let i = 0; i < n; i++) cols.push([]);
    for (const u of units) {
      let c = Math.floor(random() * n);
      while (cols[c]!.length >= cap) c = (c + 1) % n;
      cols[c]!.push(u);
    }
    board.n = n;
    board.cap = cap;
    board.cells.fill(0);
    board.heights.fill(0);
    cols.forEach((c, i) => {
      c.forEach((x, j) => (board.cells[i * cap + j] = x));
      board.heights[i] = c.length;
    });
    const all = everything(cols, cap, 100000)!;
    const truth = finishable(all, cap).has(keyOf(cols));
    search.start(board);
    let status;
    do status = search.step(1000);
    while (status === "pending");
    if (truth) solvable++;
    else unsolvable++;
    if ((status === "solved") !== truth || status === "unknown") disagree++;
    if (status === "solved" && !replays(cols, cap, Array.from(search.path.subarray(0, search.pathLength)))) badPath++;
  }
  check.require(`search vs plain exhaustive search: ${disagree} disagreements`, disagree === 0);
  check.require(`search paths that do not replay: ${badPath}`, badPath === 0);
  check.require(`the comparison holds unsolvable boards (${unsolvable})`, unsolvable >= 200);
  if (report) console.log(`search agreement: ${solvable} solvable, ${unsolvable} unsolvable boards`);
  lap("2. search agreement");
}

// ---------------------------------------------------------------- 2b. A search cut short never claims "unsolvable" (review round 2)

{
  // A search whose depth limit is below the length of every solution has to
  // give up: it must end "unknown", never "unsolvable" (the claim behind "No
  // way to finish from here"). Levels proven solvable, depth limits 3, 6 and 10.
  let claimed = 0;
  let unknown = 0;
  for (const L of [41, 44, 52, 62, 66, 101, 333]) {
    const lv = makeLevel(L, shop);
    for (const depth of [3, 6, 10]) {
      const cut = new Search(12000, depth);
      cut.start(lv.start);
      let status;
      do status = cut.step(500);
      while (status === "pending");
      if (status === "unsolvable") claimed++;
      if (status === "unknown") unknown++;
    }
  }
  check.require(`a search cut by its depth limit claimed "unsolvable" on a solvable level: ${claimed} times`, claimed === 0);
  check.require(`the depth limit was met (${unknown} searches ended unknown)`, unknown >= 15);
  lap("2b. depth limit");
}

// ---------------------------------------------------------------- 3. Slicing never changes a level

if (levelsComplete) {
  let differ = 0;
  const other = new Workshop();
  for (let L = 1; L <= 1000; L += 7) {
    deadline(`section 3 at level ${L}`);
    const job = new LevelJob(shapeFor(L), other);
    let lv: Level | null = null;
    while (!lv) lv = job.step(3);
    if (levelText(lv) !== levelText(levels[L - 1]!)) differ++;
  }
  check.require(`levels made 3 units at a time that differ from one go: ${differ}`, differ === 0);
  lap("3. slicing");
}

// ---------------------------------------------------------------- 4. Levels 1-10 cannot be stranded

if (levelsComplete) {
  for (let L = 1; L <= 10; L++) {
    const lv = levels[L - 1]!;
    const all = everything(colsOf(lv), lv.shape.cap, 100000)!;
    const good = finishable(all, lv.shape.cap);
    check.require(`level ${L}: ${all.size - good.size} of ${all.size} reachable positions are dead ends`, good.size === all.size);
  }
  const first = levels[0]!;
  check.between("level 1 certificate moves", first.solution.length, 2, 4);
  lap("4. opening");
}

// ---------------------------------------------------------------- 5. The curve's promises

if (levelsComplete) {
  const shapeOf = (lv: Level) => `${lv.shape.columns}x${lv.shape.cap}k${lv.shape.colours}e${lv.shape.spare}`;
  let tooBig = 0;
  for (const lv of levels) if (lv.shape.columns > 10 || lv.shape.colours > 9 || lv.shape.cap > 5 || lv.shape.cap < 3) tooBig++;
  check.require(`levels over the board limits: ${tooBig}`, tooBig === 0);
  // Variety over 60-1000.
  const span = levels.slice(59, 1000);
  const shares = new Map<string, number>();
  let triples = 0;
  let differ = 0;
  for (let i = 0; i < span.length; i++) {
    const k = shapeOf(span[i]!);
    shares.set(k, (shares.get(k) ?? 0) + 1);
    if (i > 0 && k !== shapeOf(span[i - 1]!)) differ++;
    if (i > 1 && k === shapeOf(span[i - 1]!) && k === shapeOf(span[i - 2]!)) triples++;
  }
  const top = Math.max(...shares.values()) / span.length;
  check.between("largest share of one shape, levels 60-1000", top, 0, 0.15);
  check.require(`a shape three times running: ${triples}`, triples === 0);
  check.between("share of consecutive levels that differ in shape", differ / (span.length - 1), 0.85, 1);
  // Rhythm: from level 11, x5/x0 breathers, x3/x8 tight from 18, the rest normal.
  let off = 0;
  for (const lv of levels.slice(10)) {
    const L = lv.shape.level;
    const want = L % 5 === 0 ? "breather" : L % 5 === 3 && L >= 18 ? "tight" : "normal";
    if (lv.shape.kind !== want || kindFor(L) !== want) off++;
  }
  check.require(`levels off the rhythm: ${off}`, off === 0);
  // Solution lengths (certificates: upper bounds on the shortest) on the plateau.
  const plateau = levels.slice(PLATEAU - 1);
  const certs = plateau.map((lv) => lv.solution.length).sort((a, b) => a - b);
  const pct = (p: number) => certs[Math.floor(p * (certs.length - 1))]!;
  check.between("plateau certificate median", pct(0.5), 18, 30);
  check.between("plateau certificate 90th percentile", pct(0.9), 24, 40);
  check.between("plateau certificate longest", certs[certs.length - 1]!, 30, 60);
  // Thought: the level maker's own greedy measure by kind on the plateau, and an independent greedy player here.
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const byKind = (kind: string) => plateau.filter((lv) => lv.shape.kind === kind);
  const own = (kind: string) => mean(byKind(kind).map((lv) => lv.greedy / 6));
  check.between("level maker's greedy share, normal plateau", own("normal"), 0.3, 0.6);
  check.require("tight below normal below breather (level maker's greedy share)", own("tight") < own("normal") - 0.15 && own("breather") > own("normal") + 0.15);
  const random = seeded(99);
  const greedyWins = (lv: Level, tries: number): number => {
    let wins = 0;
    for (let t = 0; t < tries; t++) {
      let c = colsOf(lv);
      const seen = new Set([keyOf(c)]);
      for (let m = 0; m < 150 && !isDone(c, lv.shape.cap); m++) {
        let bestRank = -1;
        let options: [number, number, number][] = [];
        const firstEmpty = c.findIndex((x) => x.length === 0);
        for (let s = 0; s < c.length; s++) {
          for (let d = 0; d < c.length; d++) {
            const n = legal(c, lv.shape.cap, s, d);
            if (!n) continue;
            if (c[d]!.length === 0 && (d !== firstEmpty || run(c[s]!) === c[s]!.length)) continue;
            const next = moved(c, s, d, n);
            if (seen.has(keyOf(next))) continue;
            const rank = c[d]!.length === 0 ? 0 : done(next[d]!, lv.shape.cap) ? 3 : n === run(c[s]!) ? 2 : 1;
            if (rank > bestRank) {
              bestRank = rank;
              options = [];
            }
            if (rank === bestRank) options.push([s, d, n]);
          }
        }
        if (!options.length) break;
        const [s, d, n] = options[Math.floor(random() * options.length)]!;
        c = moved(c, s, d, n);
        seen.add(keyOf(c));
      }
      if (isDone(c, lv.shape.cap)) wins++;
    }
    return wins / tries;
  };
  const sampleNormal = byKind("normal").filter((_, i) => i % 8 === 0);
  const sampleTight = byKind("tight").filter((_, i) => i % 8 === 0);
  const sampleBreather = byKind("breather").filter((_, i) => i % 8 === 0);
  const gN = mean(sampleNormal.map((lv) => greedyWins(lv, 4)));
  const gT = mean(sampleTight.map((lv) => greedyWins(lv, 4)));
  const gB = mean(sampleBreather.map((lv) => greedyWins(lv, 4)));
  check.between("independent greedy share, normal plateau", gN, 0.3, 0.6);
  check.require(`independent greedy: tight ${gT.toFixed(2)} < normal ${gN.toFixed(2)} < breather ${gB.toFixed(2)}`, gT < gN - 0.15 && gB > gN + 0.15);
  if (report) {
    console.log(`plateau certificates median ${pct(0.5)}, p90 ${pct(0.9)}, max ${certs[certs.length - 1]}; largest shape ${(top * 100).toFixed(1)}%`);
    console.log(`greedy (level maker) normal ${own("normal").toFixed(2)} tight ${own("tight").toFixed(2)} breather ${own("breather").toFixed(2)}`);
    console.log(`greedy (independent, ${sampleNormal.length}/${sampleTight.length}/${sampleBreather.length} levels) normal ${gN.toFixed(2)} tight ${gT.toFixed(2)} breather ${gB.toFixed(2)}`);
  }
  lap("5. curve");
}

// ---------------------------------------------------------------- 5b. Proven lengths, breathers and the opening (direction 5)

/** Bands on the board less colours: no move lowers the band count by more than one, so no solution is shorter. */
function lowerBound(cols: Cols): number {
  let bands = 0;
  const colours = new Set<number>();
  for (const c of cols) {
    for (let i = 0; i < c.length; i++) {
      colours.add(c[i]!);
      if (i === 0 || c[i] !== c[i - 1]) bands++;
    }
  }
  return bands - colours.size;
}

/** The fewest moves that finish the board (A* with the lower bound above, exact), or null past `limit` positions. */
function shortest(cols: Cols, cap: number, limit = 400000): number | null {
  // A binary heap of positions by f = g + h, deeper first on ties.
  const heapKey: number[] = [];
  const heapCols: Cols[] = [];
  const heapG: number[] = [];
  const push = (prio: number, c: Cols, g: number) => {
    let i = heapKey.length;
    heapKey.push(prio);
    heapCols.push(c);
    heapG.push(g);
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (heapKey[up]! <= heapKey[i]!) break;
      [heapKey[up], heapKey[i]] = [heapKey[i]!, heapKey[up]!];
      [heapCols[up], heapCols[i]] = [heapCols[i]!, heapCols[up]!];
      [heapG[up], heapG[i]] = [heapG[i]!, heapG[up]!];
      i = up;
    }
  };
  const pop = (): [Cols, number] => {
    const top: [Cols, number] = [heapCols[0]!, heapG[0]!];
    const lastK = heapKey.pop()!;
    const lastC = heapCols.pop()!;
    const lastG = heapG.pop()!;
    if (heapKey.length) {
      heapKey[0] = lastK;
      heapCols[0] = lastC;
      heapG[0] = lastG;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heapKey.length && heapKey[l]! < heapKey[m]!) m = l;
        if (r < heapKey.length && heapKey[r]! < heapKey[m]!) m = r;
        if (m === i) break;
        [heapKey[m], heapKey[i]] = [heapKey[i]!, heapKey[m]!];
        [heapCols[m], heapCols[i]] = [heapCols[i]!, heapCols[m]!];
        [heapG[m], heapG[i]] = [heapG[i]!, heapG[m]!];
        i = m;
      }
    }
    return top;
  };
  const best = new Map<string, number>([[keyOf(cols), 0]]);
  push(lowerBound(cols) * 1024 + 1023, cols, 0);
  let expanded = 0;
  while (heapKey.length) {
    const [c, g] = pop();
    const k = keyOf(c);
    if (best.get(k)! < g) continue;
    if (isDone(c, cap)) return g;
    if (++expanded > limit) return null;
    const firstEmpty = c.findIndex((x) => x.length === 0);
    for (let s = 0; s < c.length; s++) {
      for (let d = 0; d < c.length; d++) {
        const n = legal(c, cap, s, d);
        if (!n) continue;
        // Every empty column is the same column up to order; a whole one-colour column into one changes nothing.
        if (c[d]!.length === 0 && (d !== firstEmpty || run(c[s]!) === c[s]!.length)) continue;
        const next = moved(c, s, d, n);
        const nk = keyOf(next);
        const old = best.get(nk);
        if (old !== undefined && old <= g + 1) continue;
        best.set(nk, g + 1);
        push((g + 1 + lowerBound(next)) * 1024 + 1023 - (g + 1), next, g + 1);
      }
    }
  }
  return null;
}

if (levelsComplete) {
  // (a) Shortest solutions on the plateau, proven, on a seeded sample (direction 5: median 20-30, p90 <= 36, none over 45).
  const random = seeded(4040);
  const picked = new Set<number>();
  while (picked.size < SHORTEST_SAMPLE) picked.add(PLATEAU + Math.floor(random() * (3000 - PLATEAU + 1)));
  const lengths: number[] = [];
  let unproven = 0;
  let belowBound = 0;
  for (const L of [...picked].sort((a, b) => a - b)) {
    const lv = levels[L - 1]!;
    const cols = colsOf(lv);
    const n = shortest(cols, lv.shape.cap);
    if (n === null) {
      unproven++;
      continue;
    }
    if (n > lv.solution.length || n < lowerBound(cols)) belowBound++;
    lengths.push(n);
  }
  lengths.sort((a, b) => a - b);
  const at = (p: number) => lengths[Math.floor(p * (lengths.length - 1))] ?? -1;
  check.require(`plateau sample: ${unproven} shortest solutions not proven`, unproven === 0);
  check.require(`plateau sample: ${belowBound} shortest solutions longer than the certificate or below the bound`, belowBound === 0);
  check.between("plateau shortest solution (proven), median", at(0.5), 20, 30);
  check.between("plateau shortest solution (proven), 90th percentile", at(0.9), 0, 36);
  check.between("plateau shortest solution (proven), longest", lengths[lengths.length - 1] ?? -1, 0, 45);
  if (report) console.log(`plateau shortest (A*, ${lengths.length} levels): min ${lengths[0]} median ${at(0.5)} p90 ${at(0.9)} max ${lengths[lengths.length - 1]}`);

  // (b) Every breather past level 20 needs at least 10 moves (the bound proves it; A* where the bound is below 10).
  const breathers = levels.filter((lv) => lv.shape.kind === "breather" && lv.shape.level > 20);
  let shortBreathers = 0;
  let byAstar = 0;
  for (const lv of breathers) {
    const cols = colsOf(lv);
    if (lowerBound(cols) >= 10) continue;
    byAstar++;
    const n = shortest(cols, lv.shape.cap);
    if (n === null || n < 10) shortBreathers++;
  }
  check.require(`breathers past level 20 with a solution under 10 moves: ${shortBreathers} of ${breathers.length}`, shortBreathers === 0);

  // (c) A random player without undo fails on at least a quarter of tries on breathers past 20 (the direction's figure; measured 0.28-0.34).
  const walker = seeded(2020);
  let tries = 0;
  let fails = 0;
  for (const lv of breathers.filter((_, i) => i % 4 === 0)) {
    const cap = lv.shape.cap;
    for (let t = 0; t < 8; t++) {
      let c = colsOf(lv);
      let last = -1;
      for (let m = 0; m < 300 && !isDone(c, cap); m++) {
        let options: number[] = [];
        for (let s = 0; s < c.length; s++) {
          for (let d = 0; d < c.length; d++) {
            if (!legal(c, cap, s, d)) continue;
            if (c[d]!.length === 0 && run(c[s]!) === c[s]!.length) continue; // pointless
            options.push(s * 16 + d);
          }
        }
        // Never straight back, unless it is the only move.
        const back = (last & 15) * 16 + (last >> 4);
        if (options.length > 1 || options[0] !== back) options = options.filter((mv) => last < 0 || mv !== back);
        if (!options.length) break;
        const mv = options[Math.floor(walker() * options.length)]!;
        const s = mv >> 4;
        const d = mv & 15;
        c = moved(c, s, d, legal(c, cap, s, d));
        last = mv;
      }
      tries++;
      if (!isDone(c, cap)) fails++;
    }
  }
  check.between("random player without undo fails on breathers past 20 (share of tries)", fails / tries, 0.25, 1);

  // (d) Levels 11-15: a random walk strands (enters a position that cannot be finished) on under 15 % of runs, by exhaustive graphs.
  const strandWalk = seeded(1115);
  const rates: number[] = [];
  for (let L = 11; L <= 15; L++) {
    const lv = levels[L - 1]!;
    const cap = lv.shape.cap;
    const all = everything(colsOf(lv), cap, 200000)!;
    const good = finishable(all, cap);
    let stranded = 0;
    const WALKS = 200;
    for (let w = 0; w < WALKS; w++) {
      let c = colsOf(lv);
      for (let m = 0; m < 100 && !isDone(c, cap); m++) {
        if (!good.has(keyOf(c))) {
          stranded++;
          break;
        }
        const options: [number, number][] = [];
        for (let s = 0; s < c.length; s++) {
          for (let d = 0; d < c.length; d++) {
            if (!legal(c, cap, s, d)) continue;
            if (c[d]!.length === 0 && run(c[s]!) === c[s]!.length) continue;
            options.push([s, d]);
          }
        }
        if (!options.length) {
          stranded++;
          break;
        }
        const [s, d] = options[Math.floor(strandWalk() * options.length)]!;
        c = moved(c, s, d, legal(c, cap, s, d));
      }
    }
    rates.push(stranded / WALKS);
  }
  const strandMean = rates.reduce((a, b) => a + b, 0) / rates.length;
  check.between("random walks that strand on levels 11-15 (mean of the five levels)", strandMean, 0, 0.15);
  if (report) {
    console.log(`breathers past 20: ${breathers.length}, ${byAstar} needed A*, ${shortBreathers} under 10 moves; random player fails ${(fails / tries).toFixed(3)} of ${tries} tries`);
    console.log(`strand on levels 11-15: ${rates.map((r) => r.toFixed(3)).join(" ")}, mean ${strandMean.toFixed(3)}`);
  }
  lap("5b. proven lengths, breathers, opening");
}

// ---------------------------------------------------------------- 5k. Every-move-safe share along the certificates (direction 5, "thought, not size")
// The share of positions along a level's certificate at which every legal
// move still leaves a way to finish, by exhaustive truth here (not the game's
// search). The direction asks at most about 0.65 on normal plateau levels;
// the shipped levels are about 0.87 (spec 13.4 and 15: not met, left to the
// orchestrator and the owner). This guards the measured value from getting
// worse and the order of the kinds, and prints it.
if (levelsComplete) {
  const FREE_EVERY = 48;
  const freeShare = (kind: string) => {
    let free = 0;
    let positions = 0;
    let unknown = 0;
    const pool = levels.slice(PLATEAU - 1).filter((lv) => lv.shape.kind === kind);
    const pick = pool.filter((_, i) => i % FREE_EVERY === 0);
    for (const lv of pick) {
      deadline("5k. every-move-safe share");
      const cap = lv.shape.cap;
      const memo = new Map<string, boolean>();
      let c = colsOf(lv);
      for (const code of lv.solution) {
        let all = true;
        for (let s = 0; s < c.length && all; s++) {
          for (let d = 0; d < c.length && all; d++) {
            const n = legal(c, cap, s, d);
            if (!n) continue;
            const ok = canFinish(moved(c, s, d, n), cap, memo, 20000);
            if (ok === null) unknown++;
            else if (!ok) all = false;
          }
        }
        positions++;
        if (all) free++;
        const s = Math.floor(code / 16);
        const d = code % 16;
        c = moved(c, s, d, legal(c, cap, s, d));
      }
    }
    return { share: free / positions, levels: pick.length, unknown };
  };
  const fN = freeShare("normal");
  const fT = freeShare("tight");
  const fB = freeShare("breather");
  check.between("every-move-safe share along certificates, normal plateau (direction: about 0.65; shipped about 0.87)", fN.share, 0.5, 0.9);
  check.require(`every-move-safe share: tight ${fT.share.toFixed(2)} < normal ${fN.share.toFixed(2)} < breather ${fB.share.toFixed(2)}`, fT.share < fN.share && fN.share < fB.share);
  if (report) {
    console.log(
      `every move safe along the certificate (exact, ${fN.levels}/${fT.levels}/${fB.levels} levels): normal ${fN.share.toFixed(2)} tight ${fT.share.toFixed(2)} breather ${fB.share.toFixed(2)}; undecided children ${fN.unknown + fT.unknown + fB.unknown}`,
    );
  }
  lap("5k. every-move-safe share");
}

// ---------------------------------------------------------------- helpers to drive the game

function frames(game: ColourSortGame, n: number, dt = STEP): void {
  deadline("a game's frames");
  for (let i = 0; i < n; i++) {
    game.update(dt);
    game.render(stubContext);
  }
}

function untilReady(game: ColourSortGame): void {
  for (let i = 0; i < 2000 && !game.peek().ready; i++) frames(game, 1);
}

function tap(game: ColourSortGame, point: [number, number] | null): void {
  if (!point) return;
  game.pointerDown(point[0], point[1]);
  game.pointerUp(point[0], point[1]);
}

/** Moves column s onto d by two taps. */
function play(game: ColourSortGame, s: number, d: number): void {
  tap(game, game.columnPoint(s));
  tap(game, game.columnPoint(d));
}

/** Waits until the dead-end check knows the position in play (or gives up). */
function settleCheck(game: ColourSortGame): void {
  for (let i = 0; i < 400; i++) {
    const v = game.peek().verdict;
    if (v !== "unknown") break;
    frames(game, 1);
  }
  frames(game, 30);
}

// ---------------------------------------------------------------- 6. The dead-end check and the stuck message

{
  const random = seeded(31);
  let checked = 0;
  let dead = 0;
  let wrong = 0;
  let undecided = 0;
  let revealWrong = 0;
  let shown = 0;
  let rewindWrong = 0;
  let withheld = 0;
  let saveCount = 0;
  let rewinds = 0;
  for (let L = 11; L <= 90; L++) {
    for (let walk = 0; walk < 2; walk++) {
      const s = session(L * 10 + walk, { width: 390, height: 844, saved: { v: 1, gen: 1, level: L, ops: [] } });
      const game = createColourSort(s.env);
      untilReady(game);
      const memo = new Map<string, boolean>();
      const cap = game.peek().cap;
      const line: string[] = [game.peek().board];
      const truths: boolean[] = [true];
      for (let m = 0; m < 14; m++) {
        const view = game.peek();
        const cols = parseText(view.board);
        const opts: [number, number][] = [];
        for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) if (legal(cols, cap, a, b)) opts.push([a, b]);
        if (!opts.length || view.solved) break;
        const [a, b] = opts[Math.floor(random() * opts.length)]!;
        const savesBefore = s.saves.length;
        play(game, a, b);
        settleCheck(game);
        if (s.saves.length !== savesBefore + 1) saveCount++;
        const after = game.peek();
        if (after.solved) break;
        const truth = canFinish(parseText(after.board), cap, memo);
        line.push(after.board);
        truths.push(truth === true);
        checked++;
        if (after.verdict === "undecided") undecided++;
        else if ((after.verdict === "finishable") !== truth) {
          wrong++;
          if (report) console.log(`dead-end mismatch L${L} walk ${walk} move ${m}: verdict ${after.verdict} truth ${truth} board ${after.board} history ${after.history}`);
        }
        if (truth === false) dead++;
        // The reveal rule: shown when dead and (no useful move, or STUCK_REVEAL_MOVES moves since the dead end was entered).
        let q = truths.length - 1;
        while (q > 0 && !truths[q - 1]) q--;
        const here = truths.length - 1;
        const usefulLeft = hasUseful(parseText(after.board), cap);
        const want = !truths[here] && (!usefulLeft || here - q >= REVEAL);
        if (after.stuck !== want) revealWrong++;
        if (!truths[here] && !after.stuck) withheld++;
        if (after.stuck) {
          shown++;
          // Rewind lands on the last finishable position of this line.
          const savesBefore = s.saves.length;
          tap(game, game.buttonPoint("rewind"));
          settleCheck(game);
          if (s.saves.length !== savesBefore + 1) saveCount++;
          rewinds++;
          const back = game.peek();
          if (back.board !== line[q - 1] || back.verdict !== "finishable" || back.stuck) rewindWrong++;
          line.length = q;
          truths.length = q;
        }
      }
    }
  }
  check.require(`dead-end check wrong on ${wrong} of ${checked} positions`, wrong === 0);
  check.require(`dead-end check undecided on ${undecided} positions`, undecided === 0);
  check.require(`the walks reached dead positions (${dead})`, dead >= 100);
  check.require(`stuck message shown when it should not be, or not shown when it should: ${revealWrong}`, revealWrong === 0);
  check.require(`the stuck message was exercised (${shown})`, shown >= 20);
  check.require(`dead positions not yet announced (the delay) were met (${withheld})`, withheld >= 20);
  check.require(`STUCK_REVEAL_MOVES is the shipped ${REVEAL}`, STUCK_REVEAL_MOVES === REVEAL);
  check.require(`Rewind did not land on the last finishable position: ${rewindWrong}`, rewindWrong === 0);
  check.require(`moves and Rewinds (${rewinds}) that did not save exactly once, frames of the dead-end check included: ${saveCount}`, saveCount === 0 && rewinds >= 20);
  if (report) console.log(`dead-end check: ${checked} positions, ${dead} dead, ${shown} messages`);
  lap("6. dead ends");
}

// ---------------------------------------------------------------- 6d. Only proven dead ends are announced (direction 6)

{
  // The test-only option detectStates (beside failLevelMaking) makes the
  // dead-end check give up after 3 positions, so most positions stay
  // "undecided". While a position is undecided neither the stuck message nor
  // Rewind may show, and whenever the message shows the board is dead by the
  // exhaustive search here.
  const TINY = 3;
  const random = seeded(61);
  let undecidedFrames = 0;
  let shownUndecided = 0;
  let falseAlarm = 0;
  let shownProven = 0;
  for (const L of [41, 44, 47, 53, 62]) {
    for (let walk = 0; walk < 2; walk++) {
      const s = session(L * 7 + walk, { width: 360, height: 640, saved: { v: 1, gen: 1, level: L, ops: [] } });
      const game = createColourSort(s.env, { detectStates: TINY });
      untilReady(game);
      const memo = new Map<string, boolean>();
      const cap = game.peek().cap;
      for (let m = 0; m < 16; m++) {
        const cols = parseText(game.peek().board);
        const opts: [number, number][] = [];
        for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) if (legal(cols, cap, a, b)) opts.push([a, b]);
        if (!opts.length || game.peek().solved) break;
        const [a, b] = opts[Math.floor(random() * opts.length)]!;
        play(game, a, b);
        for (let f = 0; f < 12; f++) {
          frames(game, 1);
          const v = game.peek();
          if (v.solved) break;
          const rewindShows = v.buttons.includes("rewind");
          if (v.verdict === "undecided") {
            undecidedFrames++;
            if (v.stuck || rewindShows || v.message === "No way to finish from here") shownUndecided++;
          }
          if (v.stuck || rewindShows) {
            if (canFinish(parseText(v.board), cap, memo) !== false) falseAlarm++;
            else shownProven++;
          }
        }
      }
    }
  }
  check.require(`the stuck message or Rewind showed while the verdict was undecided: ${shownUndecided} of ${undecidedFrames} frames`, shownUndecided === 0);
  check.require(`frames with an undecided verdict were met (${undecidedFrames})`, undecidedFrames >= 20);
  check.require(`the stuck message or Rewind showed on a board that can still be finished: ${falseAlarm}`, falseAlarm === 0);
  // The option reaches only a test: the GameDef's create (used by the shell and the preview) takes the env alone.
  const viaDef = (colourSort.create as (env: unknown, testing: unknown) => ColourSortGame)(session(1).env, { detectStates: TINY });
  check.require("the shell's create cannot set detectStates", viaDef.searchBytes() === createColourSort(session(1).env).searchBytes());
  if (report) console.log(`only proven dead ends: ${undecidedFrames} undecided frames, ${shownProven} frames with the message on a proven dead end`);
  lap("6d. only proven dead ends");
}

// ---------------------------------------------------------------- 6e. Rewind right after a resume (review round 1)

{
  // A history that ends with no useful move, played without frames (so the
  // dead-end check knows nothing of it), kept, and resumed: every position but
  // the start is unknown. The message "No useful moves left" and Rewind show
  // together (review round 3: never the message without its way out), once
  // the check has walked back to where the dead end was entered. Tapped at
  // any frame after the resume, Rewind lands on a position the exhaustive
  // search here can finish; once the check has settled, both show.
  const random = seeded(67);
  let histories = 0;
  let presses = 0;
  let wrong = 0;
  let notShown = 0;
  let apart = 0;
  let early = 0;
  for (let k = 0; k < 400 && histories < 24; k++) {
    const L = 18 + (k % 100);
    const s = session(L * 13 + k, { width: 360, height: 640, saved: { v: 1, gen: 1, level: L, ops: [] } });
    const game = createColourSort(s.env);
    untilReady(game);
    const cap = game.peek().cap;
    let cols = parseText(game.peek().board);
    let reached = false;
    for (let m = 0; m < 80 && !reached; m++) {
      const opts: [number, number][] = [];
      for (let a = 0; a < cols.length; a++)
        for (let b = 0; b < cols.length; b++) {
          const n = legal(cols, cap, a, b);
          if (n && !isDone(moved(cols, a, b, n), cap)) opts.push([a, b]);
        }
      if (!opts.length) break;
      const [a, b] = opts[Math.floor(random() * opts.length)]!;
      play(game, a, b);
      cols = parseText(game.peek().board);
      reached = m >= 2 && !hasUseful(cols, cap);
    }
    if (!reached) continue;
    histories++;
    const kept = JSON.stringify(s.saves[s.saves.length - 1]);
    const memo = new Map<string, boolean>();
    for (const wait of [0, 1, 2, 4, 6, 10, 400]) {
      const g = createColourSort(session(L, { saved: JSON.parse(kept) }).env);
      untilReady(g);
      frames(g, wait);
      const v = g.peek();
      const offered = v.buttons.includes("rewind");
      const said = v.message === "No useful moves left";
      if (v.history === 0) notShown++;
      if (said !== offered || v.stuck !== offered) apart++;
      if (wait === 400 && !(offered && said)) notShown++;
      if (!offered) continue;
      if (wait < 400) early++;
      tap(g, g.buttonPoint("rewind"));
      presses++;
      const back = g.peek();
      if (back.stuck || canFinish(parseText(back.board), back.cap, memo) !== true) wrong++;
    }
  }
  check.require(`resumed dead-end histories were found (${histories})`, histories >= 20);
  check.require(`after a resume: the message or Rewind missing once the check settled: ${notShown}`, notShown === 0);
  check.require(`after a resume: the message and Rewind shown apart: ${apart} times`, apart === 0);
  check.require(`Rewind right after a resume landed on a position that cannot be finished: ${wrong} of ${presses}`, wrong === 0 && presses >= histories);
  if (report) console.log(`rewind after resume: ${histories} histories, ${presses} Rewinds (${early} before the 400th frame)`);
  lap("6e. rewind after a resume");
}

// ---------------------------------------------------------------- 6f. Rewind lands only on a position proven finishable (review round 2)

{
  // With the dead-end check cut to 25 positions (the test-only detectStates),
  // some positions stay "undecided", among them the one just before a dead
  // run. Rewind must pass over them to the last position the check proved
  // finishable (or Restart): after every Rewind the verdict is "finishable"
  // and the message is gone.
  const SMALL = 25;
  let rewinds = 0;
  let notProven = 0;
  for (let k = 1; k <= 60; k++) {
    const L = 12 + ((k * 5) % 40);
    const random = seeded(k * 11);
    const g = createColourSort(session(k, { width: 360, height: 640, saved: { v: 1, gen: 1, level: L, ops: [] } }).env, { detectStates: SMALL });
    frames(g, 5);
    for (let step = 0; step < 80; step++) {
      if (!g.peek().ready || g.peek().solved) break;
      frames(g, 30);
      const v = g.peek();
      if (v.buttons.includes("rewind")) {
        tap(g, g.buttonPoint("rewind"));
        frames(g, 3);
        const back = g.peek();
        rewinds++;
        if (back.verdict !== "finishable" || back.stuck) notProven++;
        break;
      }
      const cols = parseText(v.board);
      const opts: [number, number][] = [];
      for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) if (legal(cols, v.cap, a, b)) opts.push([a, b]);
      if (!opts.length) break;
      const [a, b] = opts[Math.floor(random() * opts.length)]!;
      play(g, a, b);
    }
  }
  check.require(`Rewind with a cut-down check landed on a position not proven finishable: ${notProven} of ${rewinds}`, notProven === 0 && rewinds >= 10);
  if (report) console.log(`rewind with a cut-down check: ${rewinds} Rewinds, all onto proven positions`);
  lap("6f. rewind onto proven positions");
}

// ---------------------------------------------------------------- 7. Fuzz: random taps never break a rule or drop a move

{
  let errors = 0;
  let illegal = 0;
  let dropped = 0;
  let broken = 0;
  let unitsWrong = 0;
  let actions = 0;
  let moves = 0;
  const starts = [1, 7, 23, 44, 58, 131];
  for (const [w, h] of SIZES) {
    for (const dt of [1 / 60, 1 / 30, 0.05]) {
      for (const L of starts) {
        const random = seeded(L * 977 + w + Math.round(dt * 1000));
        const s = session(L, { width: w, height: h, saved: { v: 1, gen: 1, level: L, ops: [] } });
        const game = createColourSort(s.env);
        try {
          untilReady(game);
          let model = parseText(game.peek().board);
          let chosen = -1;
          for (let a = 0; a < 220; a++) {
            const view = game.peek();
            const r = random();
            actions++;
            if (!view.ready) {
              frames(game, 1, dt);
              continue;
            }
            if (view.solved) {
              // Taps on the board and early taps on Next do nothing; then Next.
              tap(game, game.columnPoint(Math.floor(random() * view.columns)));
              if (game.peek().level !== view.level) dropped++;
              if (view.nextActive && r < 0.5) {
                tap(game, game.buttonPoint("next"));
                untilReady(game);
                model = parseText(game.peek().board);
                chosen = -1;
              } else frames(game, 1 + Math.floor(random() * 8), dt);
              continue;
            }
            const cap = view.cap;
            if (r < 0.62) {
              // A tap on a column (sometimes with a cancelled touch first).
              const c = Math.floor(random() * view.columns);
              const [x, y] = game.columnPoint(c);
              if (random() < 0.08) {
                game.pointerDown(x, y);
                game.pointerCancel?.();
                if (game.peek().board !== view.board || game.peek().selected !== chosen) broken++;
                continue;
              }
              tap(game, [x + (random() - 0.5) * 20, y + (random() - 0.5) * 40]);
              // The independent model of choosing.
              if (chosen < 0) {
                if (model[c]!.length && !done(model[c]!, cap)) chosen = c;
              } else if (c === chosen) chosen = -1;
              else {
                const n = legal(model, cap, chosen, c);
                if (n) {
                  model = moved(model, chosen, c, n);
                  chosen = -1;
                  moves++;
                } else if (model[c]!.length && !done(model[c]!, cap)) chosen = c;
                else chosen = -1;
              }
            } else if (r < 0.7) {
              // A drag from one column to another.
              const a1 = Math.floor(random() * view.columns);
              const b1 = Math.floor(random() * view.columns);
              const [x0, y0] = game.columnPoint(a1);
              const [x1, y1] = game.columnPoint(b1);
              game.pointerDown(x0, y0);
              game.pointerMove!((x0 + x1) / 2 + 13, (y0 + y1) / 2 + 13);
              game.pointerMove!(x1, y1);
              game.pointerUp(x1, y1);
              if (a1 !== b1 && model[a1]!.length && !done(model[a1]!, cap)) {
                const n = legal(model, cap, a1, b1);
                if (n) {
                  model = moved(model, a1, b1, n);
                  chosen = -1;
                  moves++;
                } else if (model[b1]!.length && !done(model[b1]!, cap)) chosen = b1;
                else chosen = -1;
              } else {
                // Lifted over its own column, or from a column that cannot be lifted: a tap where it lifted.
                const c = b1;
                if (chosen < 0) {
                  if (model[c]!.length && !done(model[c]!, cap)) chosen = c;
                } else if (c === chosen) chosen = -1;
                else {
                  const n = legal(model, cap, chosen, c);
                  if (n) {
                    model = moved(model, chosen, c, n);
                    chosen = -1;
                    moves++;
                  } else if (model[c]!.length && !done(model[c]!, cap)) chosen = c;
                  else chosen = -1;
                }
              }
            } else if (r < 0.8) {
              // A dimmed button does nothing (the chosen column stays chosen).
              tap(game, game.buttonPoint("undo") ?? game.buttonPoint("rewind"));
              model = parseText(game.peek().board);
              if (view.canUndo || view.stuck) chosen = -1;
            } else if (r < 0.84) {
              tap(game, game.buttonPoint("restart"));
              model = parseText(game.peek().board);
              if (view.canRestart) chosen = -1;
            } else if (r < 0.88) {
              // A tap on the background.
              tap(game, [w / 2, 30 + random() * 20]);
              chosen = -1;
            } else {
              frames(game, 1 + Math.floor(random() * 20), dt);
            }
            const after = game.peek();
            if (after.ready && !after.solved && after.level === view.level && textOf(model) !== after.board) {
              illegal++;
              model = parseText(after.board);
            }
            if (after.selected !== chosen && after.ready && !after.solved && after.level === view.level) {
              if (report && dropped < 8) console.log(`choose mismatch L${view.level} r=${r.toFixed(3)} before sel ${view.selected} after ${after.selected} model ${chosen} board ${view.board} -> ${after.board}`);
              dropped++;
              chosen = after.selected;
            }
            if (after.solved) chosen = -1;
            // Invariants.
            const cols = parseText(after.board || view.board);
            const count = new Map<number, number>();
            for (const c of cols) {
              if (c.length > after.cap) broken++;
              for (const x of c) count.set(x, (count.get(x) ?? 0) + 1);
            }
            for (const n of count.values()) if (n !== after.cap) broken++;
            if (after.flights > 6 || after.history > MAX_HISTORY) broken++;
            if (after.selected >= 0 && (!cols[after.selected]!.length || done(cols[after.selected]!, after.cap))) broken++;
            if (s.score !== after.level) broken++;
            // The picture holds every unit of the board exactly once (at rest, lifted, in flight or sealed).
            if (after.ready) {
              game.fullDraw(stubContext);
              const drawn = game.drawnUnits();
              for (let c = 0; c < drawn.length; c++) if (drawn[c] !== (c >= 1 && c <= after.colours ? after.cap : 0)) unitsWrong++;
            }
            // The kept value always replays to the board in play (or points at the next level after a solve).
            const kept = s.saves[s.saves.length - 1] as { level: number; ops: number[] } | undefined;
            if (kept && !after.solved && kept.level === after.level) {
              let c2 = parseText(after.start);
              for (const op of kept.ops) {
                if (op === 255) c2 = parseText(after.start);
                else {
                  const n = legal(c2, after.cap, Math.floor(op / 16), op % 16);
                  if (!n) broken++;
                  c2 = moved(c2, Math.floor(op / 16), op % 16, n);
                }
              }
              if (textOf(c2) !== after.board) broken++;
            }
          }
          frames(game, 60, dt);
          if (game.peek().flights !== 0) broken++;
        } catch (error) {
          errors++;
          if (report) console.log("fuzz error", error);
        }
      }
    }
  }
  check.require(`fuzz: ${errors} exceptions`, errors === 0);
  check.require(`fuzz: ${illegal} boards differ from the independent model (illegal or missing move)`, illegal === 0);
  check.require(`fuzz: ${dropped} taps chose differently from the independent model`, dropped === 0);
  check.require(`fuzz: ${broken} broken invariants`, broken === 0);
  check.require(`fuzz: ${unitsWrong} pictures that do not draw every unit exactly once`, unitsWrong === 0);
  check.require(`fuzz made moves (${moves})`, moves >= 500);
  if (report) console.log(`fuzz: ${actions} actions, ${moves} moves`);
  lap("7. fuzz");
}

// ---------------------------------------------------------------- 7b. Touch details (review round 1)

{
  const wrong: string[] = [];
  for (const [w, h] of SIZES) {
    for (const L of [3, 41, 62]) {
      const s = session(L, { width: w, height: h, saved: { v: 1, gen: 1, level: L, ops: [] } });
      const g = createColourSort(s.env);
      untilReady(g);
      frames(g, 30);
      const v = g.peek();
      const cols = parseText(v.board);
      // Restart and Undo are drawn dimmed at the start, and lit after a move.
      if (v.dimmed.join() !== "restart,undo") wrong.push(`L${L} ${w}x${h}: dimmed at the start ${v.dimmed.join()}`);
      // A tap just above the buttons, on the bottom edge of the lowest column, chooses that column.
      let low = -1;
      for (let i = 0; i < v.columns; i++) if (cols[i]!.length && !done(cols[i]!, v.cap) && (low < 0 || g.columnPoint(i)[1] > g.columnPoint(low)[1])) low = i;
      const [cx, cy] = g.columnPoint(low);
      tap(g, [cx, cy + v.layout.slotH / 2 - 2]);
      if (g.peek().selected !== low) wrong.push(`L${L} ${w}x${h}: the bottom edge of column ${low} chose ${g.peek().selected}`);
      tap(g, g.columnPoint(low));
      // A cancelled drag: the finger goes down on one column, moves to another, the touch is cancelled; a stray release changes nothing.
      let a = -1;
      let b = -1;
      for (let x = 0; x < cols.length && a < 0; x++) for (let y = 0; y < cols.length; y++) if (legal(cols, v.cap, x, y)) { a = x; b = y; break; }
      const [ax, ay] = g.columnPoint(a);
      const [bx, by] = g.columnPoint(b);
      g.pointerDown(ax, ay);
      g.pointerMove!((ax + bx) / 2, (ay + by) / 2);
      g.pointerMove!(bx, by);
      g.pointerCancel!();
      g.pointerUp(bx, by);
      if (g.peek().board !== v.board || g.peek().selected !== -1 || g.peek().history !== 0) wrong.push(`L${L} ${w}x${h}: a cancelled drag acted`);
      play(g, a, b);
      if (g.peek().dimmed.length !== 0) wrong.push(`L${L} ${w}x${h}: dimmed after a move ${g.peek().dimmed.join()}`);
    }
  }
  // Next acts only on a touch that began after its guard: one held down from when it shows until after the guard does nothing.
  {
    const s = session(1, { width: 360, height: 640 });
    const g = createColourSort(s.env);
    untilReady(g);
    for (const code of levels[0]!.solution) play(g, Math.floor(code / 16), code % 16);
    for (let i = 0; i < 120 && !g.buttonPoint("next"); i++) frames(g, 1);
    const pt = g.buttonPoint("next")!;
    g.pointerDown(pt[0], pt[1]);
    frames(g, 40);
    g.pointerUp(pt[0], pt[1]);
    if (g.peek().level !== 1) wrong.push("a long press on Next that began during its guard moved on");
    tap(g, g.buttonPoint("next"));
    if (g.peek().level !== 2) wrong.push("a tap on Next after its guard did not move on");
  }
  check.require(`touch details: ${wrong.join("; ") || "none"}`, wrong.length === 0);
  lap("7b. touch details");
}

// ---------------------------------------------------------------- 8. Undo and restart return exactly to earlier positions

{
  let wrong = 0;
  const random = seeded(5);
  for (const L of [3, 12, 27, 48, 66]) {
    const s = session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } });
    const game = createColourSort(s.env);
    untilReady(game);
    const past = [game.peek().board];
    for (let step = 0; step < 120; step++) {
      const view = game.peek();
      if (view.solved) break;
      const r = random();
      if (r < 0.6) {
        const cols = parseText(view.board);
        const opts: [number, number][] = [];
        for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) if (legal(cols, view.cap, a, b)) opts.push([a, b]);
        if (!opts.length) continue;
        const [a, b] = opts[Math.floor(random() * opts.length)]!;
        play(game, a, b);
        if (!game.peek().solved) past.push(game.peek().board);
      } else if (r < 0.7) {
        const before = game.peek().board;
        tap(game, game.buttonPoint("restart"));
        if (before !== view.start) past.push(game.peek().board);
        if (game.peek().board !== view.start) wrong++;
      } else {
        if (past.length > 1 && game.peek().buttons.includes("undo")) {
          tap(game, game.buttonPoint("undo"));
          past.pop();
          if (game.peek().board !== past[past.length - 1]) wrong++;
        }
      }
      if (random() < 0.3) frames(game, 1 + Math.floor(random() * 15));
    }
    // Undo all the way back, then no further (bounded, so a Rewind that goes nowhere fails rather than hangs).
    for (let k = 0; k < 2 * MAX_HISTORY && game.peek().canUndo; k++) {
      tap(game, game.buttonPoint("undo") ?? game.buttonPoint("rewind"));
    }
    if (game.peek().board !== game.peek().start && !game.peek().solved) wrong++;
  }
  check.require(`undo or restart did not return the expected position: ${wrong}`, wrong === 0);
  lap("8. undo and restart");
}

// ---------------------------------------------------------------- 9. Saved progress

{
  // Round trip after every action, and the full history comes back.
  let mismatch = 0;
  const random = seeded(77);
  for (const L of [2, 19, 52]) {
    const s = session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } });
    const game = createColourSort(s.env);
    untilReady(game);
    for (let step = 0; step < 40; step++) {
      const view = game.peek();
      if (view.solved) break;
      const cols = parseText(view.board);
      const opts: [number, number][] = [];
      for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) if (legal(cols, view.cap, a, b)) opts.push([a, b]);
      const r = random();
      if (r < 0.75 && opts.length) play(game, ...opts[Math.floor(random() * opts.length)]!);
      else if (r < 0.9) tap(game, game.buttonPoint("undo") ?? game.buttonPoint("rewind"));
      else tap(game, game.buttonPoint("restart"));
      const now = game.peek();
      if (now.solved) break;
      if (s.saves.length === 0) continue;
      const again = createColourSort(session(1, { saved: JSON.parse(JSON.stringify(s.saves[s.saves.length - 1])) }).env);
      untilReady(again);
      const back = again.peek();
      if (back.level !== now.level || back.board !== now.board || back.history !== now.history) mismatch++;
    }
  }
  check.require(`resumed games that differ from the game left: ${mismatch}`, mismatch === 0);

  // A long history: undo keeps at least 1000 actions (direction 7), pinned here, not read from the game;
  // played 1000 + 60 actions, folded to 1000, kept with its base, resumed, and all 1000 taken back one by one.
  check.require(`MAX_HISTORY keeps at least 1000 actions (game: ${MAX_HISTORY})`, MAX_HISTORY >= 1000);
  {
    const s = session(3, { saved: { v: 1, gen: 1, level: 40, ops: [] } });
    const game = createColourSort(s.env);
    untilReady(game);
    // Put one top band into an empty column, then move it between the two
    // empty columns (a pointless but legal move): the history grows, the level is never solved.
    const first = parseText(game.peek().board);
    const a = first.findIndex((c) => c.length && run(c) < c.length);
    let from = first.findIndex((c) => c.length === 0);
    // boards[k] is the board after action k (boards[0] before any).
    const boards: string[] = [game.peek().board];
    play(game, a, from);
    boards.push(game.peek().board);
    for (let i = 1; i < 1000 + 60; i++) {
      const cols = parseText(game.peek().board);
      const to = cols.findIndex((c, j) => c.length === 0 && j !== from);
      if (to < 0) break;
      play(game, from, to);
      boards.push(game.peek().board);
      from = to;
    }
    const actions = boards.length - 1;
    const left = game.peek();
    const kept = s.saves[s.saves.length - 1] as { base?: string; ops: number[] };
    const again = createColourSort(session(1, { saved: kept }).env);
    untilReady(again);
    check.require(
      `a folded history (${actions} actions played, ${left.history} entries kept, base kept: ${kept.base !== undefined}) resumes`,
      actions === 1060 && left.history === 1000 && kept.ops.length === 1000 && kept.base !== undefined &&
        again.peek().board === left.board && again.peek().history === 1000,
    );
    // All 1000 kept actions can be taken back, each to the board before it, in the game played and in the resumed one.
    let undoWrong = 0;
    let undone = 0;
    for (const g of [game, again]) {
      for (let k = actions; k > actions - 1000; k--) {
        tap(g, g.buttonPoint("undo"));
        frames(g, 1);
        if (g.peek().board !== boards[k - 1]) undoWrong++;
        else undone++;
      }
      if (g.peek().history !== 0 || g.peek().canUndo) undoWrong++;
    }
    check.require(`undo through a folded history: ${undone} of 2000 taken back, ${undoWrong} wrong`, undoWrong === 0 && undone === 2000);
  }

  // A folded history whose oldest entries include a dead end and a Restart
  // (review round 1): the Restart folds into the start, the dead-end check's
  // knowledge moves with the positions it belongs to, and every one of the
  // 1000 kept positions comes back by Undo, with a verdict that is never
  // "dead" (each of them can be finished), in the game played and resumed.
  {
    const L = 46;
    const s = session(4, { saved: { v: 1, gen: 1, level: L, ops: [] } });
    const game = createColourSort(s.env);
    untilReady(game);
    const cap = game.peek().cap;
    const start = game.peek().start;
    const random = seeded(23);
    const memo = new Map<string, boolean>();
    const boards: string[] = [start];
    // Phase 1: random moves (each one's verdict settled) until a position is known dead, then Restart.
    let deadSeen = false;
    for (let tries = 0; tries < 40 && !deadSeen; tries++) {
      for (let m = 0; m < 30 && !deadSeen; m++) {
        const cols = parseText(game.peek().board);
        const opts: [number, number][] = [];
        for (let a = 0; a < cols.length; a++)
          for (let b = 0; b < cols.length; b++) {
            const n = legal(cols, cap, a, b);
            if (n && !isDone(moved(cols, a, b, n), cap)) opts.push([a, b]);
          }
        if (!opts.length) break;
        play(game, ...opts[Math.floor(random() * opts.length)]!);
        boards.push(game.peek().board);
        settleCheck(game);
        deadSeen = game.peek().verdict === "dead";
      }
      if (game.peek().board !== start) {
        tap(game, game.buttonPoint("restart"));
        boards.push(game.peek().board);
        settleCheck(game);
      }
    }
    const phase1 = boards.length - 1;
    // Phase 2: one band into an empty column (a position that can be finished), then moved between the two empty columns.
    const first = parseText(start);
    let from = first.findIndex((c) => c.length === 0);
    let a = -1;
    for (let i = 0; i < first.length && a < 0; i++) {
      if (!first[i]!.length || done(first[i]!, cap)) continue;
      if (canFinish(moved(first, i, from, run(first[i]!)), cap, memo) === true) a = i;
    }
    play(game, a, from);
    boards.push(game.peek().board);
    for (let i = 1; i < MAX_HISTORY; i++) {
      const cols = parseText(game.peek().board);
      const to = cols.findIndex((c, j) => c.length === 0 && j !== from);
      play(game, from, to);
      boards.push(game.peek().board);
      from = to;
      if (i % 50 === 0) frames(game, 2);
    }
    const actions = boards.length - 1;
    const kept = s.saves[s.saves.length - 1] as { base?: string; ops: number[] };
    const again = createColourSort(session(1, { saved: kept }).env);
    untilReady(again);
    let undoWrong = 0;
    let deadVerdicts = 0;
    for (const g of [game, again]) {
      if (g.peek().history !== MAX_HISTORY || g.peek().board !== boards[actions]) undoWrong++;
      for (let k = actions; k > actions - MAX_HISTORY; k--) {
        tap(g, g.buttonPoint("undo"));
        frames(g, 2);
        const v = g.peek();
        if (v.board !== boards[k - 1]) undoWrong++;
        if (v.verdict === "dead" || v.stuck) deadVerdicts++;
      }
      if (g.peek().history !== 0 || g.peek().canUndo) undoWrong++;
    }
    check.require(
      `a folded history with a dead end and a Restart among its oldest ${phase1} actions (dead end found: ${deadSeen}): ${undoWrong} wrong boards, ${deadVerdicts} positions called dead`,
      deadSeen && phase1 >= 2 && undoWrong === 0 && deadVerdicts === 0,
    );
  }

  // Bad and old saves.
  const startOf = (saved: unknown, best = 0) => {
    const g = createColourSort(session(1, { saved, best }).env);
    untilReady(g);
    return g.peek();
  };
  let goodSecond = -1;
  let goodStart = "";
  const good = (() => {
    const s = session(1, { saved: { v: 1, gen: 1, level: 40, ops: [] } });
    const g = createColourSort(s.env);
    untilReady(g);
    const cols = parseText(g.peek().board);
    const first: [number, number] = (() => {
      for (let x = 0; x < cols.length; x++) for (let y = 0; y < cols.length; y++) if (legal(cols, g.peek().cap, x, y)) return [x, y];
      return [0, 1];
    })();
    play(g, ...first);
    const after = parseText(g.peek().board);
    let second = -1;
    for (let x = 0; x < after.length && second < 0; x++) for (let y = 0; y < after.length; y++) if (legal(after, g.peek().cap, x, y)) { second = x * 16 + y; break; }
    goodSecond = second;
    goodStart = g.peek().start;
    return s.saves[s.saves.length - 1] as { v: number; gen: number; level: number; fp: string; ops: number[] };
  })();
  // A base whose text reads but holds one unit of the wrong colour (the counts no longer match).
  const damagedBase = (() => {
    const i = goodStart.search(/[0-9]/);
    return goodStart.slice(0, i) + (goodStart[i] === "1" ? "2" : "1") + goodStart.slice(i + 1);
  })();
  const cases: [string, unknown, number, number][] = [
    // [what, saved value, expected level, expected history]
    ["nothing kept", null, 1, 0],
    ["a number", 7, 1, 0],
    ["a string", "x", 1, 0],
    ["an array", [1, 2], 1, 0],
    ["an empty object", {}, 1, 0],
    ["level 0", { ...good, level: 0 }, 1, 0],
    ["level -3", { ...good, level: -3 }, 1, 0],
    ["level 2.5", { ...good, level: 2.5 }, 1, 0],
    ["level as text", { ...good, level: "40" }, 1, 0],
    ["level too big", { ...good, level: 5_000_000 }, 1, 0],
    ["the good save", good, 40, 1],
    ["another version", { ...good, v: 2 }, 40, 0],
    ["another level maker", { ...good, gen: 99 }, 40, 0],
    ["a fingerprint that does not match", { ...good, fp: "00000000" }, 40, 0],
    ["no fingerprint", { ...good, fp: undefined }, 40, 0],
    ["history not a list", { ...good, ops: "1,2" }, 40, 0],
    ["a bad entry cuts the history", { ...good, ops: [...good.ops, "x", ...good.ops] }, 40, 1],
    ["an illegal move cuts the history", { ...good, ops: [...good.ops, 9 * 16 + 9] }, 40, 1],
    ["a bad entry before a legal move cuts the history there", { ...good, ops: [...good.ops, 300, goodSecond] }, 40, 1],
    ["a history that replays to a solved board starts the level afresh", { ...good, ops: levels[39]!.solution }, 40, 0],
    ["a base with the wrong colour counts", { ...good, base: damagedBase }, 40, 0],
    ["a huge history", { ...good, ops: new Array(5_000_000).fill(good.ops[0]) }, 40, -1],
    ["a junk base", { ...good, base: "zz" }, 40, 0],
    ["a base that is not text", { ...good, base: 12 }, 40, 0],
  ];
  for (const [what, saved, level, history] of cases) {
    let view;
    try {
      view = startOf(saved);
    } catch {
      check.require(`bad save "${what}" throws`, false);
      continue;
    }
    check.require(`bad save "${what}": level ${view.level} (want ${level})`, view.level === level);
    if (level === 40 && history === 0) check.require(`bad save "${what}": the level's start, not solved`, view.board === goodStart && !view.solved);
    if (history >= 0) check.require(`bad save "${what}": history ${view.history} (want ${history})`, view.history === history);
  }
  // Best but no save: start after the best; a save ahead of the best wins over it.
  check.require("best 12 and no save starts level 13", startOf(null, 12).level === 13);
  check.require("best 12 and a corrupt save starts level 13", startOf("junk", 12).level === 13);
  check.require("best 12 and a save at level 40 starts level 40", startOf(good, 12).level === 40);
  {
    const v = startOf(good, 39);
    check.require(`best 39 and a save at level 40 starts level 40 with its history (${v.level}, ${v.history})`, v.level === 40 && v.history === 1);
  }
  // A save behind the best (only a failed write after a solve leaves one): carry on after the best, without that save's history (review round 3).
  for (const b of [40, 52]) {
    const v = startOf(good, b);
    check.require(`best ${b} and a save at level 40 starts level ${b + 1} afresh (${v.level}, history ${v.history})`, v.level === b + 1 && v.history === 0);
  }
  check.require("a best that is not a whole number is ignored", startOf(null, Number.NaN).level === 1);
  // A best beyond the last level opens the last level, never one past it (review round 3).
  {
    const v = startOf(null, 5_000_000);
    check.require(`best 5000000 opens level ${v.level} (the last is ${MAX_LEVEL})`, v.level === MAX_LEVEL && v.ready);
  }
  // When the game saves (spec 7.2): once after every change, never per frame, never on a tap that changes nothing.
  {
    const s = session(5, { width: 390, height: 844, saved: { v: 1, gen: 1, level: 41, ops: [] } });
    const g = createColourSort(s.env);
    untilReady(g);
    const wrong: string[] = [];
    const expect = (what: string, want: number, act: () => void) => {
      const before = s.saves.length;
      act();
      const got = s.saves.length - before;
      if (got !== want) wrong.push(`${what} ${got}`);
    };
    const cols = () => parseText(g.peek().board);
    expect("300 frames at rest", 0, () => frames(g, 300));
    const empty = cols().findIndex((c) => c.length === 0);
    expect("a dead tap (an empty column, nothing chosen)", 0, () => tap(g, g.columnPoint(empty)));
    expect("a tap on the dimmed Undo", 0, () => tap(g, g.buttonPoint("undo")));
    expect("a tap on the dimmed Restart", 0, () => tap(g, g.buttonPoint("restart")));
    const liftable = cols().findIndex((c) => c.length > 0);
    expect("choosing a column", 0, () => tap(g, g.columnPoint(liftable)));
    expect("a deselect (the chosen column again)", 0, () => tap(g, g.columnPoint(liftable)));
    if (g.peek().selected !== -1 || g.peek().history !== 0) wrong.push("the taps above changed the game");
    const anyMove = (): [number, number] => {
      const c = cols();
      for (let a = 0; a < c.length; a++) for (let b = 0; b < c.length; b++) if (legal(c, g.peek().cap, a, b)) return [a, b];
      return [0, 0];
    };
    expect("a move", 1, () => play(g, ...anyMove()));
    expect("300 frames after a move (it lands, the dead-end check runs)", 0, () => frames(g, 300));
    expect("Undo", 1, () => tap(g, g.buttonPoint("undo")));
    expect("a second move", 1, () => play(g, ...anyMove()));
    expect("Restart", 1, () => tap(g, g.buttonPoint("restart")));
    expect("Undo of the Restart", 1, () => tap(g, g.buttonPoint("undo")));
    expect("300 frames at rest again", 0, () => frames(g, 300));
    check.require(`saves not one per change (what: saves made): ${wrong.join("; ") || "none"}`, wrong.length === 0);
  }

  // Solving records the best and points the save at the next level.
  {
    const s = session(1, { width: 360, height: 640 });
    const g = createColourSort(s.env);
    untilReady(g);
    let savesBeforeSolve = 0;
    const sol = levels[0]!.solution;
    sol.forEach((code, i) => {
      if (i === sol.length - 1) savesBeforeSolve = s.saves.length;
      play(g, Math.floor(code / 16), code % 16);
    });
    frames(g, 10);
    const savesAtSolve = s.saves.length - savesBeforeSolve;
    const kept = s.saves[s.saves.length - 1] as { level: number; ops: number[] };
    check.require(`solving level 1: best ${JSON.stringify(s.bests)}, kept level ${kept.level}`, s.bests.join() === "1" && kept.level === 2 && kept.ops.length === 0);
    check.require("the corner number stays at the solved level until Next", s.score === 1 && g.peek().level === 1);
    check.require("Next is not showing at once", g.buttonPoint("next") === null);
    // A tap where Next will be, during the moment, then a tap on Next as soon as it shows: both ignored.
    tap(g, [180, 586]);
    for (let i = 0; i < 60 && !g.buttonPoint("next"); i++) frames(g, 1);
    tap(g, g.buttonPoint("next"));
    frames(g, 5);
    tap(g, g.buttonPoint("next"));
    check.require("Next ignores taps during the solving moment and just after it shows", g.peek().level === 1);
    frames(g, 30);
    tap(g, g.buttonPoint("next"));
    untilReady(g);
    check.require("Next goes on after the moment", g.peek().level === 2 && s.score === 2);
    check.require(
      `saves at the solving move ${savesAtSolve} (want 1); from then to level 2 ready, taps on the solved screen and Next included, ${s.saves.length - savesBeforeSolve - savesAtSolve} (want 0)`,
      savesAtSolve === 1 && s.saves.length === savesBeforeSolve + 1,
    );
  }
  lap("9. saved progress");
}

// ---------------------------------------------------------------- 10. Layout at three sizes over every shape

{
  const shapes = new Map<string, [number, number]>();
  for (const lv of levels) shapes.set(`${lv.shape.columns}x${lv.shape.cap}`, [lv.shape.columns, lv.shape.cap]);
  for (const L of sampleLevels(400, 3000, 1_000_000, 3)) {
    const sh = shapeFor(L);
    shapes.set(`${sh.columns}x${sh.cap}`, [sh.columns, sh.cap]);
  }
  for (let k = 2; k <= 8; k++) for (let cap = 3; cap <= 5; cap++) {
    const fb = fallbackLevel({ ...shapeFor(100), colours: k, cap }).shape;
    shapes.set(`${fb.columns}x${fb.cap}`, [fb.columns, fb.cap]);
  }
  let narrow = 0;
  let short = 0;
  let close = 0;
  let overlap = 0;
  let worst = { w: 1e9, unit: 1e9, pitch: 1e9 };
  for (const [w, h] of SIZES) {
    for (const [n, cap] of shapes.values()) {
      const lay = layoutFor(w, h, n, cap);
      if (lay.rows > 2) overlap++;
      if (lay.w < 48) narrow++;
      if (lay.unit < 36) short++;
      worst = { w: Math.min(worst.w, lay.w), unit: Math.min(worst.unit, lay.unit), pitch: worst.pitch };
      for (let i = 0; i < n; i++) {
        // Lifted band of a full column stays clear of the HUD (y 54) and of the row above.
        const liftedTop = lay.y[i]! - LIFT;
        if (liftedTop < 60) overlap++;
        if (lay.x[i]! < 12 || lay.x[i]! + lay.w > w - 12) overlap++;
        if (lay.y[i]! + lay.slotH > lay.msgY - 14) overlap++;
        for (let j = 0; j < n; j++) {
          if (j === i) continue;
          if (lay.y[j] === lay.y[i]) {
            const pitch = Math.abs(lay.x[j]! - lay.x[i]!);
            worst.pitch = Math.min(worst.pitch, pitch);
            if (pitch < 56) close++;
          } else if (lay.y[j]! < lay.y[i]!) {
            // The row above ends before this column's head room starts.
            if (lay.y[j]! + lay.slotH > lay.y[i]! - HEAD) overlap++;
          }
        }
      }
      if (h - (lay.barY + BAR_H) < 28 || BAR_H < 52) overlap++;
    }
  }
  check.require(`columns narrower than 48 px: ${narrow}`, narrow === 0);
  check.require(`units shorter than 36 px: ${short}`, short === 0);
  check.require(`column centres closer than 56 px: ${close}`, close === 0);
  check.require(`layout overlaps (HUD, rows, edges, message, buttons): ${overlap}`, overlap === 0);
  if (report) console.log(`layout: ${shapes.size} shapes; narrowest ${worst.w.toFixed(1)}, smallest unit ${worst.unit}, closest centres ${worst.pitch.toFixed(1)}`);
  lap("10. layout");
}

// ---------------------------------------------------------------- 11. Bounded work, and level making that fails

{
  // Every call is cheap and does bounded work: create, update, render and the
  // pointer handlers, from levels 1 to 300, at rest and while moves are made
  // (so the dead-end check and the next level's making run). Work is counted
  // in units (deterministic): level making at most GEN_BUDGET (CREATE_BUDGET
  // in create, WAIT_BUDGET in a frame while the level is awaited) plus one position's moves, the dead-end check at most
  // DETECT_BUDGET positions plus the next check's starting position. Time:
  // each level's scenario runs three times with the same inputs and each call
  // keeps its fastest time, so a pause caused by another process is not counted.
  const OVERRUN = 90; // one position's moves: 10 columns x 9 destinations
  let worst = 0;
  let where = "";
  let worstCreate = 0;
  let whereCreate = "";
  let genMost = 0;
  let detectMost = 0;
  let genWhere = "";
  let detectWhere = "";
  let genOver = 0;
  let detectOver = 0;
  let detectTotal = 0;
  let calls = 0;
  // Levels 1-300 (every 3rd) with random moves, and three positions whose dead-end check visits
  // 378-549 positions (found by tools/find-big-check.ts): the moves are played from the level's start.
  const runs: [number, number[]][] = [];
  for (let L = 1; L <= 300; L += 3) runs.push([L, []]);
  const heavy: [number, number[], string][] = [
    [297, [7, 48, 56], "dead"],
    [704, [9], "finishable"],
    [1844, [56, 120, 105], "finishable"],
  ];
  for (const [L, ops] of heavy) runs.push([L, ops]);
  let heavyWrong = 0;
  // A level whose fastest-of-three is still over a ceiling is run up to ten more times (the machine was busy).
  const overCeiling = (best: number[], labels: string[]) =>
    best.some((ms, k) => ms > (labels[k]!.startsWith("create") ? CREATE_CEILING_MS : CALL_CEILING_MS));
  let retimed = 0;
  for (const [L, scripted] of runs) {
    const best: number[] = [];
    const labels: string[] = [];
    for (let rep = 0; rep < 13 && (rep < 3 || overCeiling(best, labels)); rep++) {
      deadline(`section 11 at level ${L}`);
      if (rep === 3) retimed++;
      const random = seeded(L * 31 + 7);
      let k = 0;
      let game!: ColourSortGame;
      const timeIt = (label: string, f: () => void) => {
        const before = game ? game.workDone() : { gen: 0, detect: 0 };
        // A frame in which the player waits for the level may make more of it (WAIT_BUDGET).
        const waiting = rep === 0 && !!game && label.startsWith("update") && !game.peek().ready;
        const t = performance.now();
        f();
        const ms = performance.now() - t;
        best[k] = Math.min(best[k] ?? Infinity, ms);
        labels[k++] = label;
        if (rep > 0) return;
        calls++;
        const after = game.workDone();
        const gen = after.gen - before.gen;
        const detect = after.detect - before.detect;
        detectTotal += detect;
        const genLimit = (label.startsWith("create") ? CREATE_BUDGET : waiting ? WAIT_BUDGET : GEN_BUDGET) + OVERRUN;
        if (gen > genLimit) genOver++;
        if (detect > DETECT_BUDGET + 1) detectOver++;
        if (gen > genMost) {
          genMost = gen;
          genWhere = label;
        }
        if (detect > detectMost) {
          detectMost = detect;
          detectWhere = label;
        }
      };
      timeIt(`create ${L}`, () => (game = createColourSort(session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } }).env)));
      const frame = (n: number) => {
        for (let f = 0; f < n; f++) {
          timeIt(`update ${L}`, () => game.update(STEP));
          timeIt(`render ${L}`, () => game.render(stubContext));
        }
      };
      const press = (p: [number, number] | null) => {
        if (!p) return;
        timeIt(`pointer ${L}`, () => game.pointerDown!(p[0], p[1]));
        timeIt(`pointer ${L}`, () => game.pointerUp!(p[0], p[1]));
      };
      frame(40);
      press(game.columnPoint(0));
      if (scripted.length) {
        if (game.peek().selected >= 0) press(game.columnPoint(game.peek().selected));
        for (const op of scripted) {
          press(game.columnPoint(op >> 4));
          press(game.columnPoint(op & 15));
        }
        frame(30);
        const want = heavy.find((h) => h[0] === L)![2];
        if (rep === 0 && game.peek().verdict !== want) heavyWrong++;
      }
      // Random legal moves, a few frames apart, then Undo: the dead-end check and the background level run.
      for (let m = 0; m < (scripted.length ? 0 : 12); m++) {
        const view = game.peek();
        if (!view.ready || view.solved) break;
        const cols = parseText(view.board);
        const opts: [number, number][] = [];
        for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) if (legal(cols, view.cap, a, b)) opts.push([a, b]);
        if (!opts.length) break;
        const [a, b] = opts[Math.floor(random() * opts.length)]!;
        if (view.selected >= 0) press(game.columnPoint(view.selected));
        press(game.columnPoint(a));
        press(game.columnPoint(b));
        frame(5);
      }
      press(game.buttonPoint("undo") ?? game.buttonPoint("rewind"));
      frame(60);
    }
    best.forEach((ms, k) => {
      if (labels[k]!.startsWith("create")) {
        if (ms > worstCreate) {
          worstCreate = ms;
          whereCreate = labels[k]!;
        }
      } else if (ms > worst) {
        worst = ms;
        where = labels[k]!;
      }
    });
  }
  check.require(`calls that made levels beyond the budget: ${genOver} of ${calls} (most ${genMost} units, ${genWhere})`, genOver === 0);
  check.require(`calls that ran the dead-end check beyond the budget: ${detectOver} of ${calls} (most ${detectMost} positions, ${detectWhere})`, detectOver === 0);
  check.require(`the dead-end check ran (${detectTotal} positions)`, detectTotal > 1000);
  check.require(`positions with a long dead-end check given the wrong verdict: ${heavyWrong}`, heavyWrong === 0);
  // Fastest of three (or more) identical runs; the work itself is about 0.5 ms at most (spec 13.6).
  check.between(`slowest update, render or pointer call in ms (${where})`, worst, 0, CALL_CEILING_MS);
  check.between(`slowest create in ms (${whereCreate})`, worstCreate, 0, CREATE_CEILING_MS);
  if (report) {
    console.log(`slowest call ${worst.toFixed(2)} ms at ${where}; slowest create ${worstCreate.toFixed(2)} ms at ${whereCreate}; ${retimed} levels re-timed`);
    console.log(`work per call: level making at most ${genMost} units (${genWhere}), dead-end check at most ${detectMost} positions (${detectWhere}), ${calls} calls`);
  }
  // Memory of the search structures.
  const g = createColourSort(session(1).env);
  check.between("bytes held by the search structures", g.searchBytes(), 100_000, 1_600_000);
  // Forced failure of level making: the fallback board is shown, can be played, and can be solved.
  const s = session(1, { saved: { v: 1, gen: 1, level: 77, ops: [] } });
  const broken = createColourSort(s.env, { failLevelMaking: true });
  untilReady(broken);
  const view = broken.peek();
  check.require("a failing level maker still shows a level (the fallback)", view.ready && view.fallback && view.level === 77);
  const fb = fallbackLevel(shapeFor(77));
  check.require("the fallback board's certificate replays", replays(colsOf(fb), fb.shape.cap, fb.solution));
  for (const code of fb.solution) play(broken, Math.floor(code / 16), code % 16);
  frames(broken, 80);
  tap(broken, broken.buttonPoint("next"));
  untilReady(broken);
  check.require("after a fallback level the game goes on", broken.peek().level === 78 && broken.peek().ready);
  for (let k = 2; k <= 9; k++) for (let cap = 3; cap <= 5; cap++) {
    const lv = fallbackLevel({ ...shapeFor(500), colours: k, cap });
    if (!replays(colsOf(lv), lv.shape.cap, lv.solution) || lv.shape.columns > 10) check.require(`fallback ${k}x${cap} is solvable and in bounds`, false);
  }
  // A search that never proves anything (it gives up after a handful of
  // positions, so every candidate is "unknown"): no unproven candidate is
  // ever kept; the level falls back to the board that is solvable by
  // construction, and whatever is kept replays to a solved board.
  {
    const tiny = new Workshop();
    (tiny as unknown as { search: Search }).search = new Search(4, SEARCH_DEPTH);
    let notReplayed = 0;
    let fellBack = 0;
    for (const L of [41, 44, 52, 66]) {
      const lv = makeLevel(L, tiny);
      if (lv.fallback) fellBack++;
      if (!replays(colsOf(lv), lv.shape.cap, lv.solution)) notReplayed++;
    }
    check.require(`with a search that proves nothing: ${fellBack} of 4 levels fell back, ${notReplayed} kept a certificate that does not replay`, fellBack === 4 && notReplayed === 0);
  }
  lap("11. work and failure");
}

// ---------------------------------------------------------------- 11e. Next does not wait (review round 2)

{
  // The next level is made in the background while this one is played: solve
  // levels 7 and 9 (the next ones, 8 and 10, take the most work of all) by
  // their certificates at an ordinary pace, wait for Next, press it, and the
  // next level is in play at once, the very level the maker makes.
  const other = new Workshop();
  let waited = 0;
  for (const L of [7, 9, 41]) {
    const lv = makeLevel(L, other);
    const after = makeLevel(L + 1, other);
    const g = createColourSort(session(L, { width: 360, height: 640, saved: { v: 1, gen: 1, level: L, ops: [] } }).env);
    untilReady(g);
    frames(g, 20);
    for (const mv of lv.solution) {
      play(g, (mv / 16) | 0, mv % 16);
      frames(g, 3);
    }
    for (let f = 0; f < 600 && !g.peek().nextActive; f++) frames(g, 1);
    tap(g, g.buttonPoint("next"));
    const v = g.peek();
    if (!v.ready || v.level !== L + 1 || v.board !== textOf(colsOf(after))) waited++;
  }
  check.require(`Next waited for a level that should have been made in the background: ${waited} of 3`, waited === 0);
  lap("11e. next without waiting");
}

// ---------------------------------------------------------------- 12. Drawing: a skipped frame looks the same as a full draw

/** The shipped safety redraw (spec 9.4): a picture lost without a reset is whole again within this many frames. */
const SAFETY = 30;

/** A 2D context's settings as a fresh canvas (or one whose size was just set) has them. */
const CANVAS_DEFAULTS: Record<string, unknown> = {
  fillStyle: "#000000",
  strokeStyle: "#000000",
  lineWidth: 1,
  lineCap: "butt",
  lineJoin: "miter",
  miterLimit: 10,
  lineDashOffset: 0,
  font: "10px sans-serif",
  textAlign: "start",
  textBaseline: "alphabetic",
  globalAlpha: 1,
};

/**
 * A recording canvas that keeps what a real one keeps: the picture (every
 * fill, stroke and text, each with the settings in effect when it was drawn)
 * and the settings themselves, which carry over from one draw to the next.
 * `reset` is what the shell's fit() does (setting canvas.width: picture blank,
 * every setting back to its default); `wipe` blanks the picture and leaves
 * the settings (pixels lost without the context being reset). A call the
 * model does not know throws, so nothing is drawn unrecorded.
 */
function recorder(width = 360, height = 640) {
  let state: Record<string, unknown> = { ...CANVAS_DEFAULTS };
  let dash: number[] = [];
  let path: string[] = [];
  const screen = { picture: [] as string[], methods: 0, sets: 0, draws: 0 };
  const fmt = (args: unknown[]) => args.map((a) => (typeof a === "number" ? a.toFixed(2) : String(a))).join(",");
  const paint = (what: string, keys: string[]) => {
    screen.picture.push(`${what} {${keys.map((k) => `${k}=${String(state[k])}`).join(" ")}}`);
  };
  const FILL = ["fillStyle", "globalAlpha"];
  const STROKE = ["strokeStyle", "lineWidth", "lineCap", "lineJoin", "miterLimit", "lineDashOffset", "globalAlpha"];
  const TEXT = ["fillStyle", "font", "textAlign", "textBaseline", "globalAlpha"];
  const methods: Record<string, (...args: unknown[]) => unknown> = {
    beginPath: () => {
      path = [];
    },
    moveTo: (...a) => void path.push(`M${fmt(a)}`),
    lineTo: (...a) => void path.push(`L${fmt(a)}`),
    arc: (...a) => void path.push(`A${fmt(a)}`),
    rect: (...a) => void path.push(`R${fmt(a)}`),
    roundRect: (...a) => void path.push(`RR${fmt(a)}`),
    closePath: () => void path.push("Z"),
    fill: () => paint(`fill[${path.join(" ")}]`, FILL),
    stroke: () => paint(`stroke[${path.join(" ")}] dash ${dash.join(",")}`, STROKE),
    fillText: (...a) => paint(`text(${fmt(a)})`, TEXT),
    fillRect: (...a) => {
      const [x, y, w, h] = a as number[];
      // An opaque rectangle over the whole canvas hides everything before it: a full draw starts.
      if (x! <= 0 && y! <= 0 && x! + w! >= width && y! + h! >= height && state.globalAlpha === 1 && String(state.fillStyle).startsWith("#")) {
        screen.picture = [];
        screen.draws++;
      }
      paint(`fillRect(${fmt(a)})`, FILL);
    },
    setLineDash: (d) => {
      dash = [...(d as number[])];
    },
    getLineDash: () => [...dash],
  };
  const ctx = new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== "string") return undefined;
        if (key in methods) {
          return (...args: unknown[]) => {
            screen.methods++;
            return methods[key]!(...args);
          };
        }
        if (key in state) return state[key];
        throw new Error(`the recording canvas does not model ${key}`);
      },
      set(_target, key, value) {
        if (typeof key !== "string" || !(key in CANVAS_DEFAULTS)) throw new Error(`the recording canvas does not model ${String(key)}`);
        screen.sets++;
        state[key] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    screen,
    reset: () => {
      state = { ...CANVAS_DEFAULTS };
      dash = [];
      path = [];
      screen.picture = [];
    },
    wipe: () => {
      screen.picture = [];
    },
  };
}

/** What a full draw of the game would show now, on a fresh canvas. */
function freshPicture(game: ColourSortGame): string {
  const fresh = recorder();
  game.fullDraw(fresh.ctx);
  return fresh.screen.picture.join("\n");
}

{
  // Frames as the shell makes them (spec 9.4): while playing, update then
  // render; a shell screen (pause, resize, a question) renders once with no
  // update and then leaves the canvas alone, so that one picture must be
  // whole; fit() resets the canvas. Also a silent wipe (the picture lost, the
  // settings kept), after which the picture must be whole again within SAFETY
  // frames. At every frame the picture on screen must equal a full draw on a
  // fresh canvas, except in the frames just after a silent wipe.
  let differ = 0;
  let skipped = 0;
  let total = 0;
  let wipes = 0;
  let quietWipes = 0;
  let stills = 0;
  let resets = 0;
  let firstDiffer = "";
  const random = seeded(13);
  for (const L of [1, 8, 30, 47, 64, 99]) {
    const s = session(L, { width: 360, height: 640, saved: { v: 1, gen: 1, level: L, ops: [] } });
    const game = createColourSort(s.env);
    const screen = recorder();
    let sinceWipe = Infinity;
    let stillNext = false;
    let quiet = 0;
    for (let f = 0; f < 900; f++) {
      if (f % 100 === 0) deadline(`section 12 at level ${L}`);
      // While quiet, nothing happens: the player looks at the board.
      const r = quiet > 0 ? 0.5 : random();
      if (quiet > 0) quiet--;
      const view = game.peek();
      let still = stillNext || r > 0.985;
      stillNext = false;
      if (view.ready && r < 0.05) {
        const c = Math.floor(random() * view.columns);
        tap(game, game.columnPoint(c));
      } else if (view.ready && r < 0.06) tap(game, game.buttonPoint("undo"));
      else if (r < 0.066) {
        // fit(): the canvas size is set; the next render may be a playing frame or a shell screen's single render.
        screen.reset();
        resets++;
        still = random() < 0.5;
      } else if (r < 0.076) {
        // The picture is lost without a reset; half the time a shell screen comes up at once (the app is sent away).
        screen.wipe();
        wipes++;
        sinceWipe = 0;
        stillNext = random() < 0.5;
        // Otherwise, half the time, a long look at the board: only the safety redraw can bring the picture back.
        if (!stillNext && random() < 0.5) {
          quiet = SAFETY + 10;
          quietWipes++;
        }
      }
      if (still) stills++;
      else game.update(STEP);
      const before = screen.screen.draws;
      game.render(screen.ctx);
      total++;
      sinceWipe++;
      if (screen.screen.draws === before) skipped++;
      const same = freshPicture(game) === screen.screen.picture.join("\n");
      if (same) sinceWipe = Infinity;
      else if (still || sinceWipe >= SAFETY) {
        differ++;
        if (!firstDiffer) firstDiffer = `level ${L} frame ${f}${still ? " (a still frame)" : ""}`;
      }
    }
  }
  check.require(`frames whose picture differs from a full draw on a fresh canvas: ${differ} of ${total} (first: ${firstDiffer || "none"})`, differ === 0);
  check.require(`frames were skipped at rest (${skipped} of ${total})`, skipped > total * 0.3);
  check.require(
    `the drawing check met resets (${resets}), silent wipes (${wipes}, ${quietWipes} followed by a long look) and still frames (${stills})`,
    resets >= 20 && wipes >= 20 && quietWipes >= 5 && stills >= 40,
  );
  let maxCalls = 0;
  let maxSets = 0;
  // The largest board, a band chosen, a move in the air: count calls in one full draw.
  for (const L of [40, 41, 42, 44, 46, 47, 49]) {
    const g = createColourSort(session(1, { width: 360, height: 640, saved: { v: 1, gen: 1, level: L, ops: [] } }).env);
    untilReady(g);
    frames(g, 40);
    const view = g.peek();
    const cols = parseText(view.board);
    let made = false;
    for (let a = 0; a < cols.length && !made; a++) for (let b = 0; b < cols.length && !made; b++) if (legal(cols, view.cap, a, b)) {
      play(g, a, b);
      made = true;
    }
    g.update(STEP * 3);
    const c2 = parseText(g.peek().board);
    const liftable = c2.findIndex((c) => c.length && !done(c, view.cap));
    tap(g, g.columnPoint(liftable));
    g.update(STEP);
    const rec = recorder();
    g.render(rec.ctx);
    maxCalls = Math.max(maxCalls, rec.screen.methods);
    maxSets = Math.max(maxSets, rec.screen.sets);
  }
  check.between("canvas calls in a full draw of the largest boards", maxCalls, 50, 350);
  if (report) {
    console.log(`drawing: ${skipped} of ${total} frames skipped; ${resets} resets, ${wipes} silent wipes (${quietWipes} then a long look), ${stills} still frames`);
    console.log(`most calls in a full draw ${maxCalls} (+ ${maxSets} settings)`);
  }
  lap("12. drawing");
}

// ---------------------------------------------------------------- 12c. Nothing is drawn under the HUD or below the buttons (review round 2)

{
  // While bands fly, and at rest, every shape the game paints keeps clear of
  // the shell's HUD row (the pause button and the corner number end at y = 54)
  // and of the strip below the buttons (BAR_BOTTOM): a stroke counts with half
  // its line width. Levels 3, 41 and 62 (one and two rows; a top-row band
  // hopping across), the first moves of their certificates, every frame of the
  // flight, at three sizes.
  const HUD_BOTTOM = 54;
  let high = 0;
  let low = 0;
  let worstTop = Infinity;
  let worstBottom = -Infinity;
  let flightFrames = 0;
  const other = new Workshop();
  for (const [w, h] of SIZES) {
    for (const L of [3, 41, 62]) {
      const lv = makeLevel(L, other);
      const g = createColourSort(session(L, { width: w, height: h, saved: { v: 1, gen: 1, level: L, ops: [] } }).env);
      untilReady(g);
      frames(g, 40);
      for (const mv of lv.solution.slice(0, 6)) {
        play(g, (mv / 16) | 0, mv % 16);
        for (let f = 0; f < 20; f++) {
          g.update(STEP);
          const rec = recorder(w, h);
          g.render(rec.ctx);
          if (g.peek().flights > 0) flightFrames++;
          for (const item of rec.screen.picture) {
            const kind = /^(fill|stroke)\[/.exec(item)?.[1];
            if (!kind) continue;
            const lw = kind === "stroke" ? Number(/lineWidth=([\d.]+)/.exec(item)?.[1] ?? 1) / 2 : 0;
            for (const m of item.matchAll(/RR([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/g)) {
              const top = Number(m[2]) - lw;
              const bottom = Number(m[2]) + Number(m[4]) + lw;
              worstTop = Math.min(worstTop, top);
              worstBottom = Math.max(worstBottom, bottom - h);
              if (top < HUD_BOTTOM) high++;
              if (bottom > h - BAR_BOTTOM + 1e-6) low++;
            }
          }
        }
      }
    }
  }
  check.require(`shapes painted under the HUD row: ${high} (highest top y ${worstTop.toFixed(1)})`, high === 0);
  check.require(`shapes painted below the buttons' lower edge: ${low} (lowest ${(-worstBottom).toFixed(1)} px above the bottom)`, low === 0);
  check.require(`bands were seen in flight (${flightFrames} frames)`, flightFrames >= 100);
  if (report) console.log(`clear of the HUD and the bottom strip: highest top ${worstTop.toFixed(1)}, lowest bottom ${(-worstBottom).toFixed(1)} px above the edge, ${flightFrames} flight frames`);
  lap("12c. HUD and bottom strip");
}

// ---------------------------------------------------------------- 13. The menu picture

{
  // Staged with a stand-in for localStorage that counts every use and holds a
  // save and a best: the menu picture must neither read nor write them.
  let storageUses = 0;
  const kept = new Map<string, string>([
    ["atpg:save:colour-sort", JSON.stringify({ v: 1, gen: 1, level: 30, ops: [] })],
    ["atpg:best:colour-sort", "29"],
  ]);
  const globals = globalThis as unknown as { localStorage?: unknown };
  const hadStorage = "localStorage" in globals;
  const before = globals.localStorage;
  globals.localStorage = {
    getItem(key: string) {
      storageUses++;
      return kept.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      storageUses++;
      kept.set(key, value);
    },
    removeItem(key: string) {
      storageUses++;
      kept.delete(key);
    },
  };
  let staged: ReturnType<typeof stagePreview>;
  try {
    staged = stagePreview(colourSort);
  } finally {
    if (hadStorage) globals.localStorage = before;
    else delete globals.localStorage;
  }
  check.require(`the preview never reads or writes storage (${storageUses} uses)`, storageUses === 0 && kept.size === 2);
  check.require("the preview does not end the run", !staged.over);
  // Each level of the staging is made once, by the game, and nothing beyond the tile's level.
  const once = new Workshop();
  for (let l = 1; l <= 8; l++) makeLevel(l, once);
  const stagedWork = (staged.instance as ColourSortGame).workDone().gen;
  check.require(`the preview's level making is levels 1-8 once (${stagedWork} units, those levels ${once.spent})`, stagedWork <= once.spent * 1.05);
  const view = (staged.instance as ColourSortGame).peek();
  check.require(`the preview is mid-puzzle with a band chosen (level ${view.level}, chosen ${view.selected})`, !view.solved && view.ready && view.selected >= 0 && view.history > 0);
  const cols = parseText(view.board);
  check.require("the preview shows a sealed column", cols.some((c) => done(c, view.cap)));
  // Ruling of revision 4: a sealed column's large mark on the tile is the dot or the square (colours 1, 2), never one that reads as a button.
  check.require("every sealed column in the preview carries the dot or the square", cols.every((c) => !done(c, view.cap) || c[0]! <= 2));
  let lands = 0;
  for (let d = 0; d < cols.length; d++) if (d !== view.selected && legal(cols, view.cap, view.selected, d)) lands++;
  check.require(`the chosen band in the preview has at least two places to land (${lands})`, lands >= 2);
  if (report) console.log(`preview: level ${view.level}, ${view.history} moves, sealed ${cols.filter((c) => done(c, view.cap)).map((c) => c[0]).join(",")}, chosen ${view.selected}, ${lands} places to land`);
  const rec = recorder();
  staged.instance.render(rec.ctx);
  check.require("the preview picture has no buttons or text", !rec.screen.picture.some((c) => c.startsWith("text(Restart") || c.startsWith("text(Undo")));
  lap("13. preview");
}

// ---------------------------------------------------------------- 14. Marks, hints, buttons, Rewind to Restart, buzzes, waiting (review round 3)

{
  // Colours and marks (direction 10): nine colours, each with its own mark;
  // no two marks the same shape turned (by any multiple of 45 degrees) or
  // mirrored, and none differing only by being filled or outlined (each mark
  // is compared by its outline alone); the ink of the marks at least 3:1
  // against every colour.
  const hexes = COLOURS.slice(1);
  check.require(`nine colours, all different (${hexes.join(" ")})`, COLOURS.length === 10 && COLOURS[0] === "" && new Set(hexes).size === 9 && hexes.every((h) => /^#[0-9a-f]{6}$/i.test(h)));
  const marks = MARKS.slice(1);
  check.require(`nine marks, all different and none empty (${marks.join(" ")})`, MARKS.length === 10 && MARKS[0] === "" && new Set(marks).size === 9 && marks.every((m) => m !== ""));
  const luminance = (hex: string) => {
    const lin = (k: number) => {
      const c = parseInt(hex.slice(1 + 2 * k, 3 + 2 * k), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * lin(0) + 0.7152 * lin(1) + 0.0722 * lin(2);
  };
  const contrast = (a: string, b: string) => {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };
  const ratios = hexes.map((h) => contrast(INK, h));
  check.require(`the marks' ink against every colour at least 3:1 (lowest ${Math.min(...ratios).toFixed(2)})`, Math.min(...ratios) >= 3);
  // Each mark's outline as points (radius 1), from the drawing calls the game makes.
  const outline = (mark: Mark): [number, number][] => {
    const pts: [number, number][] = [];
    let at: [number, number] = [0, 0];
    let first: [number, number] = [0, 0];
    const line = (to: [number, number]) => {
      for (let t = 0; t <= 1; t += 0.01) pts.push([at[0] + (to[0] - at[0]) * t, at[1] + (to[1] - at[1]) * t]);
      at = to;
    };
    const ctx = {
      moveTo: (x: number, y: number) => {
        at = [x, y];
        first = [x, y];
      },
      lineTo: (x: number, y: number) => line([x, y]),
      closePath: () => line(first),
      rect: (x: number, y: number, w: number, h: number) => {
        ctx.moveTo(x, y);
        line([x + w, y]);
        line([x + w, y + h]);
        line([x, y + h]);
        line([x, y]);
      },
      arc: (cx: number, cy: number, r: number, a0: number, a1: number, ccw = false) => {
        let span = ccw ? a0 - a1 : a1 - a0;
        while (span <= 0) span += Math.PI * 2;
        const dir = ccw ? -1 : 1;
        line([cx + r * Math.cos(a0), cy + r * Math.sin(a0)]);
        for (let t = 0; t <= 1; t += 0.005) pts.push([cx + r * Math.cos(a0 + dir * span * t), cy + r * Math.sin(a0 + dir * span * t)]);
        at = [cx + r * Math.cos(a0 + dir * span), cy + r * Math.sin(a0 + dir * span)];
      },
    };
    addMark(ctx as unknown as CanvasRenderingContext2D, mark, 0, 0, 1);
    return pts;
  };
  const GRID = 65;
  const grid = (pts: [number, number][], turn: number, mirror: boolean): Uint8Array => {
    const g = new Uint8Array(GRID * GRID);
    const c = Math.cos(turn);
    const sn = Math.sin(turn);
    for (const [x0, y] of pts) {
      const x = mirror ? -x0 : x0;
      const u = x * c - y * sn;
      const v = x * sn + y * c;
      const i = Math.round(((u + 1.25) / 2.5) * (GRID - 1));
      const j = Math.round(((v + 1.25) / 2.5) * (GRID - 1));
      // Each point covers its cell and the eight around it (a line's width).
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++) {
          const a = i + di;
          const b = j + dj;
          if (a >= 0 && b >= 0 && a < GRID && b < GRID) g[b * GRID + a] = 1;
        }
    }
    return g;
  };
  const overlap = (p: Uint8Array, q: Uint8Array) => {
    let both = 0;
    let either = 0;
    for (let k = 0; k < p.length; k++) {
      if (p[k] && q[k]) both++;
      if (p[k] || q[k]) either++;
    }
    return either ? both / either : 1;
  };
  const shapes = marks.map((m) => outline(m));
  check.require(`every mark draws something (${marks.map((m, k) => `${m} ${shapes[k]!.length}`).join(", ")})`, shapes.every((p) => p.length > 20));
  // The most two marks have in common under any turn or mirror (1 = the same shape; the nine marks share at most about 0.35).
  let most = 0;
  let mostPair = "";
  for (let a = 0; a < marks.length; a++) {
    const fixed = grid(shapes[a]!, 0, false);
    for (let b = a + 1; b < marks.length; b++) {
      for (let k = 0; k < 8; k++)
        for (const mirror of [false, true]) {
          const o = overlap(fixed, grid(shapes[b]!, (k * Math.PI) / 4, mirror));
          if (o > most) {
            most = o;
            mostPair = `${marks[a]}/${marks[b]}`;
          }
        }
    }
  }
  // The check can see a turned shape: a plus and a cross score about 1.
  const plusCross = overlap(grid(outline("plus"), 0, false), grid(outline("plus"), Math.PI / 4, false));
  const crossSeen = (() => {
    const g = grid(outline("plus"), Math.PI / 4, false);
    let m = 0;
    for (let k = 0; k < 8; k++) m = Math.max(m, overlap(g, grid(outline("plus"), (k * Math.PI) / 4, false)));
    return m;
  })();
  check.require(`the shape check sees a plus turned into a cross (${crossSeen.toFixed(2)}, unturned ${plusCross.toFixed(2)})`, crossSeen > 0.95 && plusCross < 0.5);
  check.require(`no two marks are the same shape turned, mirrored, filled or outlined (most in common ${most.toFixed(2)}, ${mostPair})`, most < 0.6);
  if (report) console.log(`marks: ink contrast ${Math.min(...ratios).toFixed(2)} to ${Math.max(...ratios).toFixed(2)}; most two marks share ${most.toFixed(2)} (${mostPair})`);

  // Hint lines (direction 10): short words on levels 1 and 2 only.
  const wrong: string[] = [];
  const fresh = (L: number) => {
    const g = createColourSort(session(L, { saved: L === 1 ? null : { v: 1, gen: 1, level: L, ops: [] } }).env);
    untilReady(g);
    frames(g, 2);
    return g;
  };
  {
    const g = fresh(1);
    const sol = levels[0]!.solution;
    if (g.peek().message !== "Tap a column to lift its top colour") wrong.push(`level 1 at the start says "${g.peek().message}"`);
    tap(g, g.columnPoint(Math.floor(sol[0]! / 16)));
    if (g.peek().message !== "Now tap where it should go") wrong.push(`level 1 with a band chosen says "${g.peek().message}"`);
    tap(g, g.columnPoint(sol[0]! % 16));
    if (g.peek().message !== "Fill each column with one colour") wrong.push(`level 1 after a move says "${g.peek().message}"`);
  }
  {
    const g = fresh(2);
    if (g.peek().message !== "Undo and Restart are free") wrong.push(`level 2 at the start says "${g.peek().message}"`);
    const code = levels[1]!.solution[0]!;
    play(g, Math.floor(code / 16), code % 16);
    if (g.peek().message !== "") wrong.push(`level 2 after a move says "${g.peek().message}"`);
  }
  for (const L of [3, 11, 41]) {
    const g = fresh(L);
    if (g.peek().message !== "") wrong.push(`level ${L} at the start says "${g.peek().message}"`);
  }
  // Where the lines sit: a hint just below the board (it explains the board,
  // and on a tall screen the message line is far below a small one); the
  // solved line on the message line, with the Next button it labels.
  let hintGap = 0;
  const textY = (entry: string | undefined) => {
    const m = entry ? /^text\(.*,(-?[\d.]+),(-?[\d.]+)\) \{/.exec(entry) : null;
    return m ? Number(m[2]) : NaN;
  };
  for (const [w, h] of SIZES) {
    for (const L of [1, 2]) {
      const g = createColourSort(session(L, { width: w, height: h, saved: L === 1 ? null : { v: 1, gen: 1, level: L, ops: [] } }).env);
      untilReady(g);
      frames(g, 2);
      const lay = layoutFor(w, h, levels[L - 1]!.start.n, levels[L - 1]!.start.cap);
      let bottom = 0;
      for (let i = 0; i < levels[L - 1]!.start.n; i++) bottom = Math.max(bottom, lay.y[i]! + lay.slotH);
      const rec = recorder(w, h);
      g.fullDraw(rec.ctx);
      const line = rec.screen.picture.find((p) => p.startsWith(`text(${g.peek().message},`));
      const y = textY(line);
      hintGap = Math.max(hintGap, y - bottom);
      if (!(y >= bottom + 24 && y <= bottom + 48 && y <= lay.msgY)) wrong.push(`level ${L} at ${w}x${h}: hint at y ${y}, board bottom ${bottom}, message line ${lay.msgY}`);
      if (L === 1) {
        for (const code of levels[0]!.solution) play(g, Math.floor(code / 16), code % 16);
        frames(g, 60);
        const done = recorder(w, h);
        g.fullDraw(done.ctx);
        const solvedLine = done.screen.picture.find((p) => p.startsWith(`text(${g.peek().message},`));
        if (!g.peek().message.startsWith("Level 1 solved") || textY(solvedLine) !== Number(lay.msgY.toFixed(2)))
          wrong.push(`level 1 at ${w}x${h}: solved line "${g.peek().message}" not on the message line (${solvedLine})`);
      }
    }
  }

  // A button acts only when the finger lifts on the button it went down on.
  {
    const g = fresh(41);
    const code = levels[40]!.solution[0]!;
    play(g, Math.floor(code / 16), code % 16);
    frames(g, 20);
    const was = g.peek();
    const undo = g.buttonPoint("undo")!;
    const restart = g.buttonPoint("restart")!;
    for (const [what, up] of [
      ["a column", g.columnPoint(0)],
      ["Restart", restart],
      ["the background above the buttons", [undo[0], was.layout.barY - 60] as [number, number]],
    ] as [string, [number, number]][]) {
      g.pointerDown(undo[0], undo[1]);
      g.pointerUp(up[0], up[1]);
      const now = g.peek();
      if (now.history !== was.history || now.board !== was.board || now.selected !== -1) wrong.push(`Undo pressed and lifted on ${what} acted`);
    }
    tap(g, undo);
    if (g.peek().history !== was.history - 1) wrong.push("Undo pressed and lifted on Undo did not act");
  }
  check.require(`hints and buttons: ${wrong.join("; ") || "none"}`, wrong.length === 0);
  if (report) console.log(`hint lines at most ${hintGap.toFixed(0)} px below the board at three sizes; solved line on the message line`);

  // Rewind from a dead end whose run starts at the kept history's base (older
  // entries folded away) acts as Restart: the board goes back to the level's
  // start, and that Restart can be undone like any other.
  {
    let restarted = 0;
    let tried = 0;
    const memo = new Map<string, boolean>();
    for (const L of [18, 23, 28, 33, 38, 43, 48, 53]) {
      const lv = levels[L - 1]!;
      const cap = lv.shape.cap;
      const random = seeded(L * 101);
      // A dead position reached by random legal moves, and a legal move from it.
      let dead: Cols | null = null;
      for (let t = 0; t < 200 && !dead; t++) {
        let cols = colsOf(lv);
        for (let m = 0; m < 40; m++) {
          const opts: [number, number, number][] = [];
          for (let a = 0; a < cols.length; a++) for (let b = 0; b < cols.length; b++) { const n = legal(cols, cap, a, b); if (n) opts.push([a, b, n]); }
          if (!opts.length) break;
          const [a, b, n] = opts[Math.floor(random() * opts.length)]!;
          cols = moved(cols, a, b, n);
          if (isDone(cols, cap)) break;
          if (hasUseful(cols, cap) && canFinish(cols, cap, memo) === false) {
            dead = cols;
            break;
          }
        }
      }
      if (!dead) continue;
      const ops: number[] = [];
      let at = dead;
      for (let m = 0; m < 3; m++) {
        let found = false;
        for (let a = 0; a < at.length && !found; a++)
          for (let b = 0; b < at.length && !found; b++) {
            const n = legal(at, cap, a, b);
            if (!n || (at[b]!.length === 0 && run(at[a]!) === at[a]!.length)) continue;
            ops.push(a * 16 + b);
            at = moved(at, a, b, n);
            found = true;
          }
      }
      if (ops.length < STUCK_REVEAL_MOVES) continue;
      // The level's fingerprint, from a save the game writes itself.
      const probe = session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } });
      const pg = createColourSort(probe.env);
      untilReady(pg);
      play(pg, Math.floor(lv.solution[0]! / 16), lv.solution[0]! % 16);
      const fp = (probe.saves[probe.saves.length - 1] as { fp: string }).fp;
      tried++;
      const g = createColourSort(session(L, { saved: { v: 1, gen: 1, level: L, fp, base: textOf(dead), ops } }).env);
      untilReady(g);
      for (let f = 0; f < 600 && !g.peek().buttons.includes("rewind"); f++) frames(g, 1);
      const v = g.peek();
      if (!v.buttons.includes("rewind") || v.history !== ops.length) continue;
      tap(g, g.buttonPoint("rewind"));
      const back = g.peek();
      if (back.board === back.start && back.history === ops.length + 1 && !back.stuck) {
        tap(g, g.buttonPoint("undo"));
        if (g.peek().board === v.board) restarted++;
      }
    }
    check.require(`Rewind from a dead folded base restarts the level (and can be undone): ${restarted} of ${tried}`, tried >= 4 && restarted === tried);
    if (report) console.log(`rewind from a dead folded base: ${restarted} of ${tried} restarted`);
  }

  // Buzzes (direction 10): one light buzz for each column finished, one heavy
  // for the solve and no light one with it; a hop taken back by Undo before
  // it lands does not seal or buzz.
  {
    let wrongBuzz = "";
    for (const L of [1, 4, 9, 41]) {
      const lv = levels[L - 1]!;
      const cap = lv.shape.cap;
      const s = session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } });
      const g = createColourSort(s.env);
      untilReady(g);
      let cols = colsOf(lv);
      let sealing = 0;
      lv.solution.forEach((code, k) => {
        const before = cols.filter((c) => done(c, cap)).length;
        cols = moved(cols, Math.floor(code / 16), code % 16, legal(cols, cap, Math.floor(code / 16), code % 16));
        if (k < lv.solution.length - 1 && cols.filter((c) => done(c, cap)).length > before) sealing++;
        play(g, Math.floor(code / 16), code % 16);
        frames(g, 30);
      });
      frames(g, 60);
      if (s.buzzes.light !== sealing || s.buzzes.heavy !== 1) wrongBuzz += ` L${L}: light ${s.buzzes.light} (want ${sealing}), heavy ${s.buzzes.heavy};`;
      // The first move that finishes a column, taken back at once.
      const t = session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } });
      const h = createColourSort(t.env);
      untilReady(h);
      let c2 = colsOf(lv);
      for (const code of lv.solution) {
        const a = Math.floor(code / 16);
        const b = code % 16;
        const before = c2.filter((c) => done(c, cap)).length;
        c2 = moved(c2, a, b, legal(c2, cap, a, b));
        play(h, a, b);
        if (c2.filter((c) => done(c, cap)).length > before && !isDone(c2, cap)) {
          const light = t.buzzes.light;
          tap(h, h.buttonPoint("undo"));
          frames(h, 40);
          if (t.buzzes.light !== light) wrongBuzz += ` L${L}: a sealing hop undone in the air buzzed;`;
          break;
        }
        frames(h, 30);
      }
      // Played fast (one frame between moves): a column sealed by an earlier
      // hop that lands after the solving move still buzzes light; only the
      // solving move's own seal is covered by the heavy buzz (review round 4).
      const u = session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } });
      const q = createColourSort(u.env);
      untilReady(q);
      for (const code of lv.solution) {
        play(q, Math.floor(code / 16), code % 16);
        frames(q, 1);
      }
      frames(q, 60);
      if (u.buzzes.light !== sealing || u.buzzes.heavy !== 1) wrongBuzz += ` L${L} fast: light ${u.buzzes.light} (want ${sealing}), heavy ${u.buzzes.heavy};`;
    }
    check.require(`buzzes:${wrongBuzz || " as expected"}`, wrongBuzz === "");
  }

  // Opened directly (a resume, or Next before the background has made it), the costliest levels are on screen within 24 frames (0.4 s at 60 fps).
  {
    let most = 0;
    let at = 0;
    for (const L of [8, 9, 10]) {
      const g = createColourSort(session(L, { saved: { v: 1, gen: 1, level: L, ops: [] } }).env);
      let f = 0;
      while (!g.peek().ready && f < 200) {
        frames(g, 1);
        f++;
      }
      if (f > most) {
        most = f;
        at = L;
      }
    }
    check.require(`frames waiting for levels 8-10 opened directly: at most ${most} (level ${at})`, most <= 24);
    if (report) console.log(`waiting for a level opened directly: at most ${most} frames (level ${at})`);
  }
  lap("14. marks, hints, buttons, rewind, buzzes, waiting");
}

check.finish("Unmix test passed.");
