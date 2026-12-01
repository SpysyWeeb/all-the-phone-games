// Balance check for Squad Rush and Hold the Line.
//
// Plays each game headlessly with scripted players, from fixed seeds, and
// checks that how long they last stays inside the intended bands. Run it with
// `npm test`; add `--report` to print the full table when tuning.
//
// The bots are not people. They react on a fixed delay and move at a capped
// speed, which is steadier than a thumb, so read the numbers as an ordering
// (idle < careless < attentive) rather than as what a player will score.

import { createHoldTheLine } from "../src/games/hold-the-line.ts";
import { createSquadRush } from "../src/games/squad-rush.ts";

const WIDTH = 390;
const HEIGHT = 844;
const STEP = 1 / 60;

declare const process: { argv: string[]; exitCode?: number };

function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const stubContext = new Proxy(
  {},
  { get: () => () => ({ addColorStop() {} }), set: () => true },
) as unknown as CanvasRenderingContext2D;

interface Result {
  seconds: number;
  score: number;
  note: string;
}

/** A scripted player: given what it can see, where it wants its finger (or null to lift). */
type Policy<View> = (view: View, random: () => number) => number | null;

interface Playable<View> {
  update(dt: number): void;
  render(ctx: CanvasRenderingContext2D): void;
  pointerDown?(x: number, y: number): void;
  pointerMove?(x: number, y: number): void;
  pointerUp?(x: number, y: number): void;
  peek(): View;
}

async function play<View>(
  create: (env: Parameters<typeof createSquadRush>[0]) => Playable<View>,
  policy: Policy<View>,
  seed: number,
  options: { reaction: number; speed: number; limit: number },
): Promise<Result> {
  const random = seeded(seed);
  const botRandom = seeded(seed + 9999);
  let score = 0;
  let note = "";
  let ended = false;
  let asked = false;
  const game = create({
    width: WIDTH,
    height: HEIGHT,
    random,
    setScore: (value) => (score = value),
    setNote: (text) => (note = text),
    end: () => (ended = true),
    buzz: () => {},
    choose: (_prompt, choices) => {
      asked = true;
      return Promise.resolve(Math.floor(botRandom() * choices.length));
    },
  });

  let seconds = 0;
  let finger: number | null = null;
  let wanted: number | null = null;
  let decideIn = 0;
  while (!ended && seconds < options.limit) {
    decideIn -= STEP;
    if (decideIn <= 0) {
      decideIn = options.reaction;
      wanted = policy(game.peek(), botRandom);
    }
    if (wanted === null) {
      if (finger !== null) game.pointerUp?.(finger, 0);
      finger = null;
    } else if (finger === null) {
      finger = WIDTH / 2;
      game.pointerDown?.(finger, 0);
    } else {
      const move = Math.max(-options.speed * STEP, Math.min(options.speed * STEP, wanted - finger));
      finger += move;
      game.pointerMove?.(finger, 0);
    }
    game.update(STEP);
    seconds += STEP;
    if (asked) {
      asked = false;
      // Let the game's answer handler run before the next step.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  // Drawing must not throw at any point a run can end in.
  game.render(stubContext);
  return { seconds, score, note };
}

// ---- Squad Rush players. The finger drags the squad, so a policy returns
// where the squad should be and the harness turns that into a drag.

type RushView = ReturnType<ReturnType<typeof createSquadRush>["peek"]>;

function rushPolicy(kind: "idle" | "sweep" | "shooter" | "attentive"): Policy<RushView> {
  return (view) => {
    if (kind === "idle") return null;
    // The drag is relative, so aim the finger by the squad's offset from where it should be.
    const steer = (target: number) => WIDTH / 2 + (target - view.squadX) * 4;
    if (kind === "sweep") return steer(WIDTH / 2 + Math.sin(view.time * 1.3) * 150);

    const nearestFoe = view.foes.reduce<RushView["foes"][number] | null>((best, foe) => (!best || foe.y > best.y ? foe : best), null);
    if (kind === "shooter") return steer(nearestFoe ? nearestFoe.x : view.squadX);

    const gate = view.gates.find((candidate) => view.squadY - candidate.y < 260);
    if (gate) return steer(gate.amounts[0] >= gate.amounts[1] ? WIDTH * 0.25 : WIDTH * 0.75);
    const block = view.blocks[0];
    if (block) {
      // Give up on a block that will not break in time and step out of its way.
      const hopeless = view.squadY - block.y < 150 && block.hp > view.units * 4;
      const centre = block.x + block.w / 2;
      return steer(hopeless ? WIDTH - centre : centre);
    }
    return steer(nearestFoe ? nearestFoe.x : view.squadX);
  };
}

// ---- Hold the Line players. The finger position is the aim.

type LineView = ReturnType<ReturnType<typeof createHoldTheLine>["peek"]>;

function linePolicy(kind: "idle" | "parked" | "gates" | "attentive"): Policy<LineView> {
  return (view) => {
    if (kind === "idle") return null;
    if (kind === "parked") return WIDTH / 2;
    const base = view.bases[0];
    if (!base) return WIDTH / 2;
    // Aim through a gate standing in front of the base, if there is one.
    const gate = view.gates.find((candidate) => Math.abs(candidate.x + candidate.w / 2 - base.x) < base.halfWidth + candidate.w / 2);
    const attack = gate ? Math.max(base.x - base.halfWidth, Math.min(base.x + base.halfWidth, gate.x + gate.w / 2)) : base.x;
    if (kind === "gates") return attack;
    // Break off to stop an enemy that is getting close to the line.
    const threat = view.enemies.filter((enemy) => enemy.y > view.lineY * 0.6).sort((a, b) => b.y - a.y)[0];
    return threat ? threat.x : attack;
  };
}

function summary(results: Result[]): { median: number; low: number; high: number; score: number } {
  const times = results.map((result) => result.seconds).sort((a, b) => a - b);
  const scores = results.map((result) => result.score).sort((a, b) => a - b);
  return {
    median: times[Math.floor(times.length / 2)]!,
    low: times[0]!,
    high: times[times.length - 1]!,
    score: scores[Math.floor(scores.length / 2)]!,
  };
}

const RUNS = 12;
const report = process.argv.includes("--report");
const failures: string[] = [];

function expectBetween(name: string, value: number, low: number, high: number): void {
  const ok = value >= low && value <= high;
  if (!ok) failures.push(`${name}: ${value.toFixed(0)} is outside ${low}..${high}`);
}

async function measure<View>(
  label: string,
  create: Parameters<typeof play<View>>[0],
  policy: Policy<View>,
  options: Parameters<typeof play<View>>[3],
): Promise<ReturnType<typeof summary>> {
  const results: Result[] = [];
  for (let seed = 1; seed <= RUNS; seed++) results.push(await play(create, policy, seed, options));
  const stats = summary(results);
  if (report) {
    console.log(
      `${label.padEnd(28)} ${stats.median.toFixed(0).padStart(4)}s (${stats.low.toFixed(0)}-${stats.high.toFixed(0)})  score ${stats.score}  e.g. ${results[0]!.note}`,
    );
  }
  return stats;
}

const human = { reaction: 0.25, speed: 500, limit: 600 };
const slow = { reaction: 0.4, speed: 300, limit: 600 };

const rushIdle = await measure("Squad Rush, idle", createSquadRush, rushPolicy("idle"), human);
const rushSweep = await measure("Squad Rush, sweeping", createSquadRush, rushPolicy("sweep"), human);
const rushShooter = await measure("Squad Rush, shooter", createSquadRush, rushPolicy("shooter"), slow);
const rushAttentive = await measure("Squad Rush, attentive", createSquadRush, rushPolicy("attentive"), human);

const lineIdle = await measure("Hold the Line, idle", createHoldTheLine, linePolicy("idle"), human);
const lineParked = await measure("Hold the Line, parked", createHoldTheLine, linePolicy("parked"), human);
const lineGates = await measure("Hold the Line, gates only", createHoldTheLine, linePolicy("gates"), slow);
const lineAttentive = await measure("Hold the Line, attentive", createHoldTheLine, linePolicy("attentive"), human);

// Doing nothing loses quickly in both games.
expectBetween("Squad Rush idle survival", rushIdle.median, 8, 40);
expectBetween("Hold the Line idle survival", lineIdle.median, 15, 60);
// An attentive player gets a run of a few minutes, not seconds and not forever.
expectBetween("Squad Rush attentive survival", rushAttentive.median, 100, 330);
expectBetween("Hold the Line attentive survival", lineAttentive.median, 100, 330);
// Paying attention has to beat not paying attention.
if (rushAttentive.median < rushSweep.median * 1.3) failures.push("Squad Rush: attentive play barely beats sweeping");
if (lineAttentive.score < lineParked.score * 1.5) failures.push("Hold the Line: attentive play barely beats a parked thumb");
if (rushShooter.median < rushIdle.median) failures.push("Squad Rush: shooting does worse than idling");
if (lineGates.score < lineParked.score) failures.push("Hold the Line: aiming at gates does worse than a parked thumb");

if (failures.length > 0) {
  console.error("Balance check failed:\n- " + failures.join("\n- "));
  process.exitCode = 1;
} else {
  console.log(`Balance check passed (${RUNS} seeded runs per player).`);
}
