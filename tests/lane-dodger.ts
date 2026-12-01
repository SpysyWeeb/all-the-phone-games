// Headless checks for Lane Dodger: the controls, the rules that must always
// hold, and how long scripted players last on three phone sizes.
//
// The players are not people. "Reactive" players read the next two rows
// perfectly and tap after a fixed delay; "anticipating" players plan each move
// for when the row beside them clears, with timing noise and the odd wrong-way
// tap. Read their scores as an ordering and as a check that small and tall
// phones play alike, not as what a person will score.

import { createLaneDodger, laneDodger, rateAt, type LaneDodgerView } from "../src/games/lane-dodger.ts";
import { stagePreview } from "../src/shell/preview.ts";
import { checker, report, seeded, session, spread, STEP, stubContext } from "./support/harness.ts";

const SIZES: [number, number][] = [
  [360, 640],
  [390, 844],
  [430, 930],
];
const SEEDS = Array.from({ length: 12 }, (_, index) => index + 1);
/** Planners vary more from run to run, so their bands use twice the seeds. */
const PLANNER_SEEDS = Array.from({ length: 24 }, (_, index) => index + 1);
const c = checker("Lane Dodger");
type Game = ReturnType<typeof createLaneDodger>;

function fresh(width = 390, height = 844, seed = 1) {
  const run = session(seed, { width, height });
  let ends = 0;
  const end = run.env.end;
  run.env.end = () => { ends += 1; end(); };
  return { run, game: createLaneDodger(run.env), ends: () => ends };
}
function frames(game: Game, count: number) {
  for (let index = 0; index < count; index++) game.update(STEP);
}

// ---- Controls -------------------------------------------------------------
{
  const cases: [string, (g: Game) => void, number][] = [
    ["slide 21 px keeps the lane", (g) => { g.pointerDown!(100, 400); g.pointerMove!(121, 400); }, 1],
    ["slide 22 px moves one lane", (g) => { g.pointerDown!(100, 400); g.pointerMove!(122, 400); }, 2],
    ["slide 22 px left moves one lane", (g) => { g.pointerDown!(100, 400); g.pointerMove!(78, 400); }, 0],
    ["slide 22 then back 22 returns", (g) => { g.pointerDown!(100, 400); g.pointerMove!(122, 400); g.pointerMove!(100, 400); }, 1],
    ["slide 67 px left from the right lane is one lane", (g) => { g.pointerDown!(300, 400); g.pointerMove!(322, 400); g.pointerMove!(255, 400); }, 1],
    ["slide 68 px left from the right lane is two lanes", (g) => { g.pointerDown!(300, 400); g.pointerMove!(322, 400); g.pointerMove!(254, 400); }, 0],
    ["a slide then lift does not also tap", (g) => { g.pointerDown!(100, 400); g.pointerMove!(122, 400); g.pointerUp!(122, 400); }, 2],
    ["quick tap on the right", (g) => { g.pointerDown!(300, 400); frames(g, 6); g.pointerUp!(300, 400); }, 2],
    ["quick tap on the left", (g) => { g.pointerDown!(50, 400); g.pointerUp!(50, 400); }, 0],
    ["a slow 0.45 s tap still steers", (g) => { g.pointerDown!(300, 400); frames(g, 27); g.pointerUp!(300, 400); }, 2],
    ["a thumb rested 0.6 s then lifted does not steer", (g) => { g.pointerDown!(300, 400); frames(g, 36); g.pointerUp!(300, 400); }, 1],
    ["a cancelled touch does not steer", (g) => { g.pointerDown!(300, 400); g.pointerCancel!(); g.pointerUp!(300, 400); }, 1],
    ["a NaN position is ignored", (g) => { g.pointerDown!(100, 400); g.pointerMove!(Number.NaN, 400); }, 1],
    ["after a NaN position a slide still works from the same anchor", (g) => { g.pointerDown!(100, 400); g.pointerMove!(Number.NaN, 400); g.pointerMove!(122, 400); }, 2],
    ["a press at a NaN position starts no slide", (g) => { g.pointerDown!(Number.NaN, 400); g.pointerMove!(100, 400); g.pointerMove!(300, 400); }, 1],
    ["a press at a NaN position is not a tap", (g) => { g.pointerDown!(Number.NaN, 400); g.pointerUp!(300, 400); }, 1],
    ["a lift at a NaN position is not a tap", (g) => { g.pointerDown!(300, 400); g.pointerUp!(Number.NaN, 400); }, 1],
  ];
  for (const [label, act, lane] of cases) {
    const { game } = fresh();
    act(game);
    c.require(`controls: ${label} (lane ${game.peek().lane}, want ${lane})`, game.peek().lane === lane);
  }
  const { run, game } = fresh();
  game.pointerDown!(100, 400);
  game.pointerMove!(122, 400);
  game.pointerMove!(168, 400);
  game.pointerMove!(260, 400);
  c.require("controls: one light buzz per lane actually changed", run.buzzes.light === 1 && game.peek().lane === 2);
}

// ---- Scripted players -----------------------------------------------------

const open = (blocked: boolean[]) => [0, 1, 2].filter((lane) => !blocked[lane]);
const nearest = (lanes: number[], lane: number) => [...lanes].sort((a, b) => Math.abs(a - lane) - Math.abs(b - lane))[0]!;
const ahead = (v: LaneDodgerView) => v.rows.filter((row) => row.y < v.carY + v.carH - 6).sort((a, b) => b.y - a.y);
const beside = (v: LaneDodgerView, row: { y: number }) => row.y + v.blockH > v.carY + 6;

/** The lane a player reading the two nearest rows wants. */
function wanted(v: LaneDodgerView): number {
  const [row, next] = ahead(v);
  if (!row) return v.lane;
  if (beside(v, row)) {
    if (!next) return v.lane;
    const goal = open(next.blocked).includes(v.lane) ? v.lane : nearest(open(next.blocked), v.lane);
    const step = Math.sign(goal - v.lane);
    let lane = v.lane;
    while (lane !== goal && !row.blocked[lane + step]) lane += step;
    return lane;
  }
  const choices = open(row.blocked);
  const good = next ? choices.filter((lane) => open(next.blocked).some((other) => Math.abs(other - lane) <= (open(next.blocked).length === 1 ? 0 : 1))) : choices;
  const pool = good.length > 0 ? good : choices;
  return pool.includes(v.lane) ? v.lane : nearest(pool, v.lane);
}

interface Player {
  name: string;
  kind: "idle" | "random" | "reactive" | "anticipating";
  /** Reactive: seconds between seeing the road and the tap. */
  reaction?: number;
  /** Anticipating: timing noise, lateness and wrong-way rate. */
  sigma?: number;
  bias?: number;
  slip?: number;
  /** Seconds before the player starts to look and act at all. */
  delay?: number;
}
const IDLE: Player = { name: "idle", kind: "idle" };
const RANDOM: Player = { name: "random tapper", kind: "random" };
const SLOW: Player = { name: "slow (0.45 s)", kind: "reactive", reaction: 0.45 };
const AVERAGE: Player = { name: "average (0.3 s)", kind: "reactive", reaction: 0.3 };
const GOOD: Player = { name: "good (0.2 s)", kind: "reactive", reaction: 0.2 };
const PERFECT: Player = { name: "perfect", kind: "reactive", reaction: 0 };
/** Someone on their first run: reads the hint for 2.3 s, then plays slowly. */
const FIRST_TIMER: Player = { name: "first-timer", kind: "reactive", reaction: 0.45, delay: 2.3 };
const CAREFUL_A: Player = { name: "careful planner", kind: "anticipating", sigma: 0.14, bias: 0.12, slip: 0.08 };
const AVERAGE_A: Player = { name: "average planner", kind: "anticipating", sigma: 0.1, bias: 0.08, slip: 0.05 };
const GOOD_A: Player = { name: "good planner", kind: "anticipating", sigma: 0.07, bias: 0.05, slip: 0.03 };
const SKILLED_A: Player = { name: "skilled planner", kind: "anticipating", sigma: 0.04, bias: 0.03, slip: 0.01 };

interface Result {
  score: number;
  seconds: number;
  ended: boolean;
  crashedAt: number;
  note: string;
  ends: number;
  rows: Map<number, LaneDodgerView["rows"][number]>;
  /** Free window of each crossover when it reached the car, in units of the normal window. */
  crossWindows: number[];
}

/** `look` runs after every update, for checks that need the live game. */
function play(player: Player, seed: number, width: number, height: number, limit: number, look?: (game: Game, v: LaneDodgerView) => void): Result {
  const { run, game, ends } = fresh(width, height, seed);
  const own = seeded(seed * 7919 + 13);
  const gauss = () => { let sum = 0; for (let i = 0; i < 6; i++) sum += own(); return (sum - 3) / Math.sqrt(0.5); };
  const queue: { at: number; lane: number }[] = [];
  const taps: { at: number; direction: number }[] = [];
  const planned = new Set<number>();
  const rows = new Map<number, LaneDodgerView["rows"][number]>();
  const reached = new Set<number>();
  const crossWindows: number[] = [];
  let time = 0, lastTap = -1, target = 1, nextRandomTap = 0.5, crashedAt = -1, lastScore = 0, lastClear = -1;
  const tap = (direction: number) => {
    const x = direction < 0 ? width * 0.25 : width * 0.75;
    game.pointerDown!(x, height / 2);
    game.pointerUp!(x, height / 2);
  };
  while (!run.ended && time < limit) {
    const v = game.peek();
    // Invariants, every frame. A broken one stops the run at once, so a leak
    // fails fast instead of slowing every later frame.
    if (![v.carX, v.speed, v.window, v.time, ...v.rows.map((row) => row.y)].every(Number.isFinite)) { c.require(`${player.name} seed ${seed} ${width}x${height}: a number went bad at ${time.toFixed(2)} s`, false); break; }
    if (v.rows.length > 4) { c.require(`${player.name} seed ${seed} ${width}x${height}: ${v.rows.length} rows alive`, false); break; }
    if (v.lane < 0 || v.lane > 2) { c.require(`${player.name} seed ${seed}: lane ${v.lane}`, false); break; }
    if (run.score < lastScore || run.score > lastScore + 1) c.require(`${player.name} seed ${seed}: score jumped ${lastScore} -> ${run.score}`, false);
    if (v.crashed && run.score !== lastScore) c.require(`${player.name} seed ${seed}: score changed during the crash hold`, false);
    lastScore = run.score;
    if (v.crashed && crashedAt < 0) crashedAt = time;
    for (const row of v.rows) {
      if (!rows.has(row.id)) rows.set(row.id, row);
      if (row.passed && !rows.get(row.id)!.passed) { rows.set(row.id, row); lastClear = time; }
      if (!reached.has(row.id) && beside(v, row)) {
        reached.add(row.id);
        if (row.kind === "cross" && lastClear >= 0) crossWindows.push((time - lastClear) * rateAt(time));
      }
    }

    if (player.kind === "random") {
      if (time >= nextRandomTap) { tap(own() < 0.5 ? -1 : 1); nextRandomTap = time + 0.3 + own() * 1.2; }
    } else if (player.kind === "reactive" && !v.crashed && time >= (player.delay ?? 0)) {
      queue.push({ at: time + player.reaction!, lane: wanted(v) });
      while (queue.length > 0 && queue[0]!.at <= time) target = queue.shift()!.lane;
      if (target !== v.lane && time - lastTap >= (player.reaction === 0 ? 0 : 0.08)) { tap(target > v.lane ? 1 : -1); lastTap = time; }
    } else if (player.kind === "anticipating" && !v.crashed) {
      for (const t of taps.slice()) if (t.at <= time) { tap(t.direction); taps.splice(taps.indexOf(t), 1); }
      const [row, next] = ahead(v);
      if (row && !planned.has(row.id)) {
        const goalRow = beside(v, row) ? next : row;
        if (goalRow) {
          planned.add(row.id);
          const safe = open(goalRow.blocked).includes(v.lane) ? v.lane : nearest(open(goalRow.blocked), v.lane);
          const wait = beside(v, row) ? (v.carY + v.carH - 6 - row.y) / v.speed : Math.max(0, (v.carY - (row.y + v.blockH)) / v.speed - 0.25);
          for (let n = 0; n < Math.abs(safe - v.lane); n++) {
            const direction = Math.sign(safe - v.lane) * (own() < player.slip! ? -1 : 1);
            taps.push({ at: time + Math.max(0, wait + player.bias! + player.sigma! * gauss()) + n * 0.07, direction });
          }
        }
      }
    }
    game.update(STEP);
    game.render(stubContext);
    time += STEP;
    if (look) look(game, game.peek());
  }
  // Let a pending hold finish so `ended` and the end count are final.
  if (game.peek().crashed) frames(game, 40);
  return { score: run.score, seconds: time, ended: run.ended, crashedAt, note: run.note, ends: ends(), rows, crossWindows };
}

// ---- Rules that always hold ---------------------------------------------

function checkRows(label: string, rows: Result["rows"]) {
  const list = [...rows.values()].sort((a, b) => a.id - b.id);
  let lastCross = -1;
  for (let index = 1; index < list.length; index++) {
    const before = list[index - 1]!, row = list[index]!;
    const count = row.blocked.filter(Boolean).length;
    if (count < 1 || count > 2) c.require(`${label}: row ${row.id} blocks ${count} lanes`, false);
    const reachable = open(before.blocked).every((from) => open(row.blocked).some((to) => Math.abs(to - from) <= 1));
    // Chevrons are drawn in the gap stored on the row, so it must be the cross gap.
    if (row.kind === "cross" ? !(row.gap > list[0]!.gap + 1) : Math.abs(row.gap - list[0]!.gap) > 1e-6) c.require(`${label}: row ${row.id} (${row.kind}) has gap ${row.gap.toFixed(1)}`, false);
    if (row.kind === "cross") {
      if (reachable) c.require(`${label}: crossover row ${row.id} is not a two-lane move`, false);
      if (before.kind !== "setup") c.require(`${label}: crossover row ${row.id} has no setup row before it`, false);
      const gap = row.id - lastCross;
      if (!(lastCross < 0 ? row.id >= 20 && row.id <= 21 : gap >= 20 && gap <= 21)) c.require(`${label}: crossover at row ${row.id} after ${lastCross}`, false);
      lastCross = row.id;
    } else if (!reachable) {
      c.require(`${label}: row ${row.id} needs a hidden two-lane move`, false);
    }
  }
  return lastCross;
}

for (const [width, height] of SIZES) {
  for (const seed of SEEDS.slice(0, 4)) {
    const idle = play(IDLE, seed, width, height, 20);
    c.require(`idle ${width}x${height} seed ${seed}: the run ends`, idle.ended);
    c.require(`idle ${width}x${height} seed ${seed}: end called once (${idle.ends})`, idle.ends === 1);
    c.between(`idle ${width}x${height} seed ${seed}: crash-to-game-over hold`, idle.seconds - idle.crashedAt, 0.38, 0.44);
    c.require(`idle ${width}x${height} seed ${seed}: note says how long (${idle.note})`, /^Survived \d+:\d\d$/.test(idle.note));
  }
  for (const seed of SEEDS.slice(0, 3)) {
    const perfect = play(PERFECT, seed, width, height, 150);
    c.require(`a perfect player survives 150 s on ${width}x${height} seed ${seed}`, !perfect.ended);
    const last = checkRows(`perfect ${width}x${height} seed ${seed}`, perfect.rows);
    c.require(`${width}x${height} seed ${seed}: crossovers keep coming (last at row ${last})`, last >= 140);
    for (const ratio of perfect.crossWindows) c.between(`${width}x${height} seed ${seed}: crossover window / normal window`, ratio, 1.35, 1.65);
  }
}
// Pacing: the free window is the same on every size, and keeps shrinking slowly.
for (const [width, height] of [[320, 480], [360, 640], [390, 844], [430, 930], [800, 1280], [640, 360]] as [number, number][]) {
  const { game } = fresh(width, height);
  const v = game.peek();
  c.between(`${width}x${height}: free window at the start`, v.freeRun / v.speed, 0.645, 0.665);
  if (height === 640 || height === 844) c.between(`${width}x${height}: time from row to row at the start`, v.rowGap / v.speed, 1.1, 1.16);
}
c.between("free window at 66.5 s", 1 / rateAt(66.5), 0.228, 0.238);
c.between("free window at 150 s", 1 / rateAt(150), 0.21, 0.222);
c.between("free window at 600 s", 1 / rateAt(600), 0.185, 0.195);
c.require("the window never grows", [0, 10, 60, 66, 67, 100, 200, 297, 298, 400].every((t, i, all) => i === 0 || rateAt(t) >= rateAt(all[i - 1]!)));
{
  // The first row reaches the car about 1.8 s in, on every size.
  for (const [width, height] of SIZES) {
    const { game } = fresh(width, height);
    let time = 0;
    while (!game.peek().rows.some((row) => beside(game.peek(), row)) && time < 5) { game.update(STEP); time += STEP; }
    c.between(`${width}x${height}: first row reaches the car`, time, 1.7, 1.85);
  }
}
{
  // The first row always leaves the starting lane open, so a player still
  // reading the hint scores 1, and the first row that can need a move is the
  // second one.
  const MANY = Array.from({ length: 200 }, (_, index) => index + 1);
  for (const [width, height] of SIZES) {
    // When the second row reaches the car. The pace does not depend on the seed.
    let second = -1;
    {
      const { game } = fresh(width, height, 1);
      while (second < 0 && game.peek().time < 5) {
        game.update(STEP);
        const v = game.peek();
        if (v.rows.some((row) => row.id === 1 && beside(v, row))) second = v.time;
      }
    }
    let lowest = Infinity, earliest = Infinity, starts = 0, unfair = 0;
    for (const seed of MANY) {
      const { run, game } = fresh(width, height, seed);
      if (!game.peek().rows[0]!.blocked[1]) starts += 1;
      const firstTwo = new Map<number, boolean[]>();
      while (!game.peek().crashed && game.peek().time < 60) {
        for (const row of game.peek().rows) if (row.id <= 1) firstTwo.set(row.id, row.blocked);
        game.update(STEP);
      }
      // The second row's gap is one lane change from every gap of the first.
      const [zero, one] = [firstTwo.get(0)!, firstTwo.get(1)!];
      if (!open(zero).every((from) => open(one).some((to) => Math.abs(to - from) <= 1))) unfair += 1;
      lowest = Math.min(lowest, run.score);
      earliest = Math.min(earliest, game.peek().time);
    }
    c.require(`${width}x${height}: the first row leaves the middle lane open on ${starts} of ${MANY.length} seeds`, starts === MANY.length);
    c.require(`${width}x${height}: the second row is fair after the first on every seed (${unfair} unfair)`, unfair === 0);
    c.require(`${width}x${height}: an idle player scores at least 1 on every one of ${MANY.length} seeds (lowest ${lowest})`, lowest >= 1);
    c.require(`${width}x${height}: no seed needs a lane change before the second row arrives (earliest ${earliest.toFixed(3)} s, second row ${second.toFixed(3)} s)`, second > 0 && earliest >= second - 1e-9);
    const firsts = MANY.map((seed) => play(FIRST_TIMER, seed, width, height, 30).score);
    c.require(`${width}x${height}: a first-timer (2.3 s still, then 0.45 s reaction) never ends on 0 (lowest ${Math.min(...firsts)})`, Math.min(...firsts) >= 1);
    if (report) console.log(`${width}x${height}: idle lowest ${lowest}, earliest crash ${earliest.toFixed(3)} s, second row ${second.toFixed(3)} s, first-timer ${JSON.stringify(spread(firsts))}`);
  }
}
{
  // The car's sideways easing depends only on the time passed, not on the
  // frame rate, and at 60 fps it closes 22/60 of the distance per frame.
  const at = (fps: number, seconds: number) => {
    const { game } = fresh();
    game.pointerDown!(380, 400);
    game.pointerUp!(380, 400);
    for (let index = 0; index < Math.round(seconds * fps); index++) game.update(1 / fps);
    return game.peek();
  };
  for (const seconds of [1 / 6, 1 / 3]) {
    const xs = [30, 60, 120, 144].map((fps) => at(fps, seconds).carX);
    c.require(`car easing: same position after ${seconds.toFixed(3)} s at 30, 60, 120 and 144 fps (${xs.map((x) => x.toFixed(3)).join(", ")})`, Math.max(...xs) - Math.min(...xs) < 0.01);
    const v = at(60, seconds);
    const old = v.laneXs[1]! + (v.laneXs[2]! - v.laneXs[1]!) * (1 - (38 / 60) ** Math.round(seconds * 60));
    c.require(`car easing: 60 fps unchanged after ${seconds.toFixed(3)} s (${v.carX.toFixed(6)} against ${old.toFixed(6)})`, Math.abs(v.carX - old) < 1e-6);
  }
}
// Odd sizes: no throw, no NaN, rows tracked even when a gap is taller than the screen.
for (const [width, height] of [[320, 480], [640, 360], [600, 400], [800, 1280], [280, 400], [1024, 600]] as [number, number][]) {
  try {
    const perfect = play(PERFECT, 2, width, height, 60);
    c.require(`odd size ${width}x${height}: a perfect player survives 60 s`, !perfect.ended);
    checkRows(`odd size ${width}x${height}`, perfect.rows);
  } catch (error) {
    c.require(`odd size ${width}x${height}: threw ${String(error)}`, false);
  }
}
{
  const a = play(AVERAGE, 5, 390, 844, 120);
  const b = play(AVERAGE, 5, 390, 844, 120);
  c.require("replaying a seed gives the same run", a.score === b.score && a.seconds === b.seconds);
  const scores = new Set(SEEDS.map((seed) => play(AVERAGE, seed, 390, 844, 120).score));
  c.require("different seeds give different runs", scores.size >= 4);
}
{
  // The crash hold: score frozen, input ignored, no buzz from the game, then one end.
  const { run, game, ends } = fresh();
  let time = 0;
  c.require("hint shows at the start", game.peek().hint);
  while (!game.peek().crashed && time < 20) { game.update(STEP); time += STEP; }
  c.require("hint hidden during the crash", !game.peek().hint);
  const score = run.score;
  const lane = game.peek().lane;
  const crashTime = game.peek().time;
  game.pointerDown!(300, 400);
  game.pointerUp!(300, 400);
  // The road shakes by up to about 6 px for a quarter of a second, then stops.
  let shake = 0, lateShake = 0;
  for (let index = 0; index < 22; index++) {
    const { ctx, calls } = recorder();
    game.render(ctx);
    const moved = Math.max(0, ...calls.filter((call) => call.op === "translate").map((call) => Math.hypot(call.args[0]!, call.args[1]!)));
    if (game.peek().time - crashTime < 0.2) shake = Math.max(shake, moved);
    else if (game.peek().time - crashTime > 0.26) lateShake = Math.max(lateShake, moved);
    game.update(STEP);
  }
  c.between("crash hold: strongest shake in px", shake, 3, 7.5);
  c.require(`crash hold: the shake has stopped by 0.26 s (${lateShake.toFixed(2)} px)`, lateShake === 0);
  c.require("crash hold: score frozen, taps ignored, run not yet over", run.score === score && game.peek().lane === lane && !run.ended);
  // The shell shows the note on any overlay, so a pause in the hold must not say "Survived".
  c.require(`crash hold: no game-over note yet (${JSON.stringify(run.note)})`, run.note === "");
  frames(game, 60);
  c.require("crash hold: the run ends once after the hold", run.ended && ends() === 1);
  const secs = Math.floor(crashTime);
  c.require(`crash hold: the note gives the time of the crash (${run.note} at ${crashTime.toFixed(2)} s)`, run.note === `Survived ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`);
  c.require("no heavy buzz from the game (the shell buzzes at the end)", run.buzzes.heavy === 0);
}
{
  // The hint stays until three rows have passed.
  const { run, game } = fresh(390, 844, 3);
  let atTwo = false, atThree = true;
  for (let time = 0; time < 12 && run.score < 4; time += STEP) {
    const v = game.peek();
    const target = wanted(v);
    if (target !== v.lane) { const x = target > v.lane ? 380 : 10; game.pointerDown!(x, 400); game.pointerUp!(x, 400); }
    game.update(STEP);
    if (run.score === 2) atTwo = game.peek().hint;
    if (run.score === 3) atThree = game.peek().hint;
  }
  c.require(`hint: shown after two rows, gone after three (${atTwo}, ${atThree})`, atTwo && !atThree);
}
{
  const { instance, over } = stagePreview(laneDodger);
  const v = (instance as unknown as { peek(): LaneDodgerView }).peek();
  const twoLane = v.rows.some((row) => row.y > 0 && row.y < v.carY && row.blocked.filter(Boolean).length === 2);
  c.require(`preview: mid-play, not crashed, hint gone, a two-lane row coming (passed ${v.passed})`, !over && !v.crashed && !v.hint && v.passed >= 3 && twoLane);
}

// ---- Rows and hitbox -------------------------------------------------------
{
  // More rows block two lanes as the score rises: about 1 in 4 at the start,
  // about 2 in 3 from row 60 on. Counted over normal rows only.
  const share = (rows: LaneDodgerView["rows"][number][]) => rows.filter((row) => row.blocked.filter(Boolean).length === 2).length / rows.length;
  const all: LaneDodgerView["rows"][number][] = [];
  for (const seed of PLANNER_SEEDS) all.push(...play(PERFECT, seed, 390, 844, 75).rows.values());
  const normal = (low: number, high: number) => all.filter((row) => row.kind === "normal" && row.id >= low && row.id <= high);
  c.between("two-lane rows among rows 0-10", share(normal(0, 10)), 0.12, 0.36);
  c.between("two-lane rows among rows 25-35", share(normal(25, 35)), 0.4, 0.64);
  c.between("two-lane rows from row 60 on", share(normal(60, Infinity)), 0.57, 0.73);
  if (report) console.log("two-lane share", [[0, 10], [25, 35], [60, Infinity]].map(([a, b]) => `${a}-${b}: ${share(normal(a!, b!)).toFixed(3)} of ${normal(a!, b!).length}`).join(", "));
}
{
  // Sideways forgiveness: steering into a block beside the car crashes only
  // once the car overlaps it by more than about 8 px. Stepped finely so the
  // overlap is measured to within a pixel.
  for (const [width, height] of SIZES) {
    for (const seed of [1, 2, 3]) {
      const { game } = fresh(width, height, seed);
      const first = game.peek().rows[0]!;
      // Stand in an open lane next to a blocked one.
      const lane = [0, 1, 2].find((index) => !first.blocked[index] && [index - 1, index + 1].some((other) => first.blocked[other]))!;
      if (lane !== 1) { const x = lane < 1 ? 10 : width - 10; game.pointerDown!(x, 400); game.pointerUp!(x, 400); }
      let v = game.peek();
      while (v.rows[0]!.y + v.blockH < v.carY + 6 + 20) { game.update(STEP); v = game.peek(); }
      const into = first.blocked[lane - 1] ? lane - 1 : lane + 1;
      const overlap = () => game.peek().carW - Math.abs(game.peek().laneXs[into]! - game.peek().carX);
      let before = overlap();
      const label = `hitbox ${width}x${height} seed ${seed}`;
      c.require(`${label}: no crash standing beside the block (overlap ${before.toFixed(1)})`, !game.peek().crashed);
      const x = into < lane ? 10 : width - 10;
      game.pointerDown!(x, 400);
      game.pointerUp!(x, 400);
      for (let step = 0; step < 2000 && !game.peek().crashed; step++) { before = overlap(); game.update(1 / 2000); }
      c.require(`${label}: steering into the block crashes`, game.peek().crashed);
      c.between(`${label}: sideways overlap at the crash`, overlap(), 6, 10.5);
      c.between(`${label}: sideways overlap one step before`, before, 5, 9);
    }
  }
}

// ---- Drawing --------------------------------------------------------------
// A context that records what is drawn, for the parts of the game that only
// show in the picture.

interface Call { op: string; args: number[]; fill: unknown; stroke: unknown }
function recorder(): { ctx: CanvasRenderingContext2D; calls: Call[] } {
  const calls: Call[] = [];
  const state: Record<string, unknown> = {};
  const ctx = new Proxy(state, {
    get: (_target, key) => (typeof key === "string" && key in state ? state[key] : (...args: number[]) => { calls.push({ op: String(key), args, fill: state.fillStyle, stroke: state.strokeStyle }); }),
    set: (_target, key, value) => { state[String(key)] = value; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, calls };
}
{
  const label = "drawing 390x844";
  const hues: number[] = [];
  let chevronFrames = 0, dashFrames = 0, lastDash: number | null = null, lastSpeed = 0;
  const run = play(PERFECT, 1, 390, 844, 45, (game, v) => {
    const { ctx, calls } = recorder();
    game.render(ctx);
    // Road markings move with the traffic.
    const dash = calls.find((call) => call.op === "fillRect" && call.args[2] === 4 && call.args[3] === 30);
    if (dash && lastDash !== null) {
      const moved = (((dash.args[1]! - lastDash) % 64) + 64) % 64;
      const want = (lastSpeed * STEP) % 64;
      if (Math.abs(moved - want) > 0.5) c.require(`${label}: dashes moved ${moved.toFixed(1)} px in a frame at ${lastSpeed.toFixed(0)} px/s`, false);
      dashFrames += 1;
    }
    lastDash = dash ? dash.args[1]! : null;
    lastSpeed = v.speed;
    // Blocks are reds and pinks.
    for (const call of calls) {
      const match = call.op === "roundRect" && typeof call.fill === "string" && /^hsl\(([\d.]+) 80% 60%\)$/.exec(call.fill);
      if (match) hues.push(Number(match[1]));
    }
    // Chevrons sit in the free road below a crossover row and point from the
    // setup row's gap to the crossover's gap.
    const cross = v.rows.find((row) => row.kind === "cross");
    const setup = cross && v.rows.find((row) => row.id === cross.id - 1);
    if (!cross || !setup || cross.y + v.blockH < 0 || setup.y > 844) return;
    const from = open(setup.blocked)[0]!, to = open(cross.blocked)[0]!;
    const lines = calls.filter((call) => (call.op === "moveTo" || call.op === "lineTo") && call.stroke === "rgba(255,255,255,0.5)");
    if (lines.length !== 9) { c.require(`${label}: ${lines.length / 3} chevrons drawn for a crossover`, false); return; }
    chevronFrames += 1;
    const middle = (cross.y + v.blockH + setup.y) / 2;
    // In the lanes, clear of the 4 px dashed dividers; in the free road; under the traffic.
    const dividers = [(v.laneXs[0]! + v.laneXs[1]!) / 2, (v.laneXs[1]! + v.laneXs[2]!) / 2];
    const clearance = Math.min(...lines.flatMap((line) => dividers.map((x) => Math.abs(line.args[0]! - x))));
    if (clearance < 12) { c.require(`${label}: a chevron comes within ${clearance.toFixed(1)} px of a lane divider`, false); return; }
    const top = Math.min(...lines.map((line) => line.args[1]!)), bottom = Math.max(...lines.map((line) => line.args[1]!));
    if (top < cross.y + v.blockH + 4 || bottom > setup.y - 4) { c.require(`${label}: chevrons reach a row (${top.toFixed(0)}-${bottom.toFixed(0)})`, false); return; }
    const firstBlock = calls.findIndex((call) => call.op === "roundRect" && typeof call.fill === "string" && call.fill.startsWith("hsl("));
    if (firstBlock >= 0 && calls.indexOf(lines[8]!) > firstBlock) { c.require(`${label}: chevrons drawn over the traffic`, false); return; }
    for (let k = 0; k < 3; k++) {
      const [start, tip] = [lines[k * 3]!, lines[k * 3 + 1]!];
      const ok = Math.sign(tip.args[0]! - start.args[0]!) === Math.sign(to - from)
        && Math.abs(tip.args[1]! - middle) < 2
        && tip.args[0]! > Math.min(v.laneXs[from]!, v.laneXs[to]!) && tip.args[0]! < Math.max(v.laneXs[from]!, v.laneXs[to]!);
      if (!ok) { c.require(`${label}: chevron ${k} at (${tip.args[0]!.toFixed(0)}, ${tip.args[1]!.toFixed(0)}) does not point from lane ${from} to ${to} midway between the rows`, false); return; }
    }
  });
  c.require(`${label}: the run lasted (${run.seconds.toFixed(0)} s)`, !run.ended);
  c.require(`${label}: chevrons checked on ${chevronFrames} frames`, chevronFrames > 30);
  c.require(`${label}: dashes checked on ${dashFrames} frames`, dashFrames > 2000);
  c.require(`${label}: ${hues.length} block hues, all between 340 and 390`, hues.length > 1000 && hues.every((hue) => hue >= 340 && hue <= 390));
  c.between(`${label}: spread of block hues`, Math.max(...hues) - Math.min(...hues), 40, 50);
}

// ---- Difficulty bands -----------------------------------------------------

const table: Record<string, string> = {};
const medians = new Map<string, number>();
const PLAYERS = [IDLE, RANDOM, SLOW, AVERAGE, GOOD, CAREFUL_A, AVERAGE_A, GOOD_A, SKILLED_A];
for (const player of PLAYERS) {
  for (const [width, height] of SIZES) {
    const runs = (player.kind === "anticipating" ? PLANNER_SEEDS : SEEDS).map((seed) => play(player, seed, width, height, 300));
    const score = spread(runs.map((run) => run.score));
    const seconds = spread(runs.map((run) => run.seconds));
    medians.set(`${player.name} ${height}`, score.median);
    medians.set(`${player.name} ${height} s`, seconds.median);
    medians.set(`${player.name} ${height} <3`, runs.filter((run) => run.score < 3).length);
    for (const run of runs) if (run.seconds < 300 && !run.ended) c.require(`${player.name}: a run neither ended nor reached the limit`, false);
    table[`${player.name} ${width}x${height}`] = `score ${score.median} (${score.low}-${score.high}), ${seconds.median.toFixed(1)} s (${seconds.low.toFixed(1)}-${seconds.high.toFixed(1)})`;
  }
}
const m = (name: string, height: number, what = "") => medians.get(`${name} ${height}${what}`)!;
const BANDS: [Player, number, number][] = [
  [IDLE, 0, 4],
  [RANDOM, 0, 3],
  [SLOW, 8, 28],
  [AVERAGE, 30, 65],
  [GOOD, 70, 140],
  [CAREFUL_A, 3, 20],
  [AVERAGE_A, 10, 45],
  [GOOD_A, 30, 110],
  [SKILLED_A, 80, 350],
];
for (const [, height] of SIZES) {
  for (const [player, low, high] of BANDS) c.between(`${player.name} median score at height ${height}`, m(player.name, height), low, high);
  c.between(`average planner median run at height ${height}`, m(AVERAGE_A.name, height, " s"), 10, 45);
  c.between(`skilled planner median run at height ${height}`, m(SKILLED_A.name, height, " s"), 50, 200);
  c.require(`careful planner scores 3+ in at least 18 of 24 runs at height ${height}`, m(CAREFUL_A.name, height, " <3") <= 6);
  const order = [IDLE, SLOW, AVERAGE, GOOD].map((p) => m(p.name, height));
  c.require(`reactive ordering at height ${height}: ${order.join(" < ")}`, order.every((value, i) => i === 0 || value > order[i - 1]!));
  const plan = [CAREFUL_A, AVERAGE_A, GOOD_A, SKILLED_A].map((p) => m(p.name, height));
  c.require(`planner ordering at height ${height}: ${plan.join(" < ")}`, plan.every((value, i) => i === 0 || value > plan[i - 1]!));
}
for (const player of [SLOW, AVERAGE, GOOD, AVERAGE_A, GOOD_A, SKILLED_A]) {
  const values = SIZES.map(([, height]) => m(player.name, height));
  c.between(`${player.name}: largest / smallest median across sizes`, Math.max(...values) / Math.min(...values), 1, 1.3);
}

if (report) console.table(table);
c.finish();
