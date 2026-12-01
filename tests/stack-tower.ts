// Headless test for Stack Tower.
//
// Plays the game from fixed seeds with scripted players and checks the exact
// rules, invariants on every frame, and that difficulty stays inside its
// bands. The players are not people: they aim at the block below with a fixed
// timing and aim noise and have no touch latency, so read the bands as an
// ordering, not as what a person will score. Run with `--report` to print the
// measured numbers.
//
// Two known robot strategies are not capped here, on purpose:
// - A zero-noise bot that taps on the best frame never loses. That was true
//   before too: the perfect window is wider than one frame of travel at every
//   speed. No person can do it.
// - A zero-noise bot that taps exactly k frames after the block reaches the
//   tower can last long at some sizes (a cut leaves a width equal to k frames
//   of travel, so the next drop at the same delay lines up). With 10 ms of
//   timing noise, still better than a person, it scores about 5; the
//   "reactor" check below pins that.

import { createStackTower, stackTower } from "../src/games/stack-tower.ts";
import { stagePreview } from "../src/shell/preview.ts";
import { checker, report, seeded, session, spread, STEP } from "./support/harness.ts";

const ck = checker("Stack Tower test");
// Each failing label is reported once, however many frames it fails on.
const seen = new Set<string>();
function fail(label: string, ok: boolean): void {
  if (!ok && !seen.has(label)) { seen.add(label); ck.require(label, false); }
}

let fills = 0;
const texts: string[] = [];
/** What one render drew, in order, with the fill style each call used. Recorded only by draw(). */
interface Drawn { kind: "rect" | "text"; style: string; x: number; y: number; w: number; text: string }
let recording: Drawn[] | null = null;
let fillStyle = "";
const counting = new Proxy(
  {},
  {
    get: (_t, key) =>
      key === "fillRect"
        ? (x: number, y: number, w: number) => { fills += 1; recording?.push({ kind: "rect", style: fillStyle, x, y, w, text: "" }); }
        : key === "fillText"
          ? (text: string, x: number, y: number) => { texts.push(text); recording?.push({ kind: "text", style: fillStyle, x, y, w: 0, text }); }
          : key === "fillStyle" ? fillStyle : () => ({}),
    set: (_t, key, value) => { if (key === "fillStyle") fillStyle = String(value); return true; },
  },
) as unknown as CanvasRenderingContext2D;
/** Renders one frame and returns what it drew. */
function draw(game: { render(ctx: CanvasRenderingContext2D): void }): Drawn[] {
  recording = [];
  game.render(counting);
  const out = recording;
  recording = null;
  texts.length = 0;
  return out;
}

function gauss(r: () => number): number {
  return Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
}

type Game = ReturnType<typeof createStackTower>;
type View = ReturnType<Game["peek"]>;

function expectedSpeed(score: number): number {
  return Math.min(900, Math.min(170 + 9 * score, 520) + 1.5 * Math.max(0, score - 39));
}

// ---------- scripted players ----------
type Policy = (v: View, t: number, dt: number, r: () => number) => boolean;
function aimer(timing: number, aim: number, double = 0): () => Policy {
  return () => {
    let due: number | null = null, again: number | null = null;
    return (v, t, dt, r) => {
      if (again !== null && again < t + dt) { again = null; return true; }
      if (due === null) {
        const vel = v.mover.dir * v.speed, distance = v.top.x - v.mover.x;
        if (distance * vel > 0) due = t + distance / vel + gauss(r) * timing + (gauss(r) * aim) / v.speed;
      }
      if (due !== null && due < t + dt) { due = null; if (double && r() < double) again = t + 0.1; return true; }
      return false;
    };
  };
}
const PLAYERS: Record<string, () => Policy> = {
  random: () => { let wait = -1; return (_v, _t, dt, r) => { if (wait < 0) wait = 0.3 + r() * 1.5; wait -= dt; if (wait <= 0) { wait = 0.3 + r() * 1.5; return true; } return false; }; },
  "first-timer": aimer(0.15, 40),
  careless: aimer(0.1, 20),
  average: aimer(0.06, 8),
  "double-tapper": aimer(0.06, 8, 0.3),
  good: aimer(0.04, 5),
  skilled: aimer(0.025, 3),
  expert: aimer(0.012, 1.5),
  spam: () => () => true,
  // Reacts to the block touching the tower, with a reaction time no person can beat.
  reactor: () => { let score = -1, fire = -1; return (v, t, _dt, r) => { if (v.score !== score) { score = v.score; fire = -1; } if (v.mover.armed && fire < 0) fire = t + Math.max(0, 0.05 + gauss(r) * 0.01); return fire >= 0 && t >= fire; }; },
};

function checkFrame(v: View, label: string): void {
  const nums = [v.top.x, v.top.w, v.mover.x, v.mover.w, v.camera, v.speed, v.tolerance, v.label, v.ending];
  fail(`${label}: a number is not finite`, nums.every(Number.isFinite));
  fail(`${label}: top block outside the base column`, v.top.x >= v.baseX - 1e-6 && v.top.x + v.top.w <= v.baseX + v.baseW + 1e-6);
  fail(`${label}: top width out of range`, v.top.w >= 2 && v.top.w <= v.baseW + 1e-9);
  fail(`${label}: speed off the curve`, v.speed === expectedSpeed(v.score));
  fail(`${label}: too many scraps`, v.scraps <= 9);
  fail(`${label}: too many blocks kept`, v.kept <= 40);
  fail(`${label}: too many rows drawn`, v.drawn <= 20);
}

function play(name: string, seed: number, size: [number, number] = [390, 844], fps = 60, limit = 900) {
  const run = session(seed, { width: size[0], height: size[1] });
  const game = createStackTower(run.env);
  const r = seeded(seed * 7919 + 13);
  const policy = PLAYERS[name]!();
  const dt = 1 / fps;
  let t = 0, lastScore = 0, ends = 0;
  const end = run.env.end;
  run.env.end = () => { ends += 1; end(); };
  const label = `${name} ${size.join("x")} ${fps}fps`;
  while (!run.ended && t < limit) {
    game.update(dt);
    game.render(counting);
    t += dt;
    const v = game.peek();
    checkFrame(v, label);
    fail(`${label}: score went down`, run.score >= lastScore);
    fail(`${label}: peek score differs from the shown score`, v.score === run.score);
    if (run.score > lastScore && v.below && v.top.w <= v.below.w + 1e-9) {
      fail(`${label}: a block hangs over the one below`, v.top.x >= v.below.x - 1e-6 && v.top.x + v.top.w <= v.below.x + v.below.w + 1e-6);
    }
    lastScore = run.score;
    if (v.over || v.ending > 0) continue;
    if (policy(v, t, dt, r)) game.pointerDown!(0, 0);
  }
  fail(`${label}: end() called ${ends} times`, ends <= 1);
  const v = game.peek();
  return { score: run.score, seconds: t, ended: run.ended, regrows: v.regrows };
}

// ---------- rules ----------
function fresh(size: [number, number] = [390, 844]) {
  const run = session(1, { width: size[0], height: size[1] });
  let ends = 0;
  const end = run.env.end;
  run.env.end = () => { ends += 1; end(); };
  return { run, game: createStackTower(run.env), ends: () => ends };
}
function until(game: Game, test: (v: View) => boolean, dt = STEP, max = 3000): void {
  for (let i = 0; i < max && !test(game.peek()); i++) game.update(dt);
}
/**
 * Moves the block in fine steps until, one `finalDt` step later, it sits at `target` px from the top block
 * (mover.x - top.x, signed), then takes that step and taps. The target must be met after the block is armed.
 */
function dropAt(game: Game, target: number, finalDt = STEP): void {
  until(game, (v) => v.mover.armed && (target - offsetNow(v)) * v.mover.dir <= v.speed * finalDt, 1 / 6000, 600000);
  game.update(finalDt);
  const off = offsetNow(game.peek());
  if (Math.abs(off - target) > 0.1) ck.require(`test helper: wanted offset ${target}, got ${off.toFixed(2)}`, false);
  game.pointerDown!(0, 0);
}
/** A drop that leaves 1 px of overlap, which is a total miss. */
function miss(game: Game): void {
  const v = game.peek();
  dropAt(game, -v.mover.dir * (v.top.w - 1), 1 / 6000);
}
function offsetNow(v: View): number { return v.mover.x - v.top.x; }

// 1. Early taps do nothing.
for (const at of [0, 0.1, 0.2, 0.4]) {
  const { run, game } = fresh();
  for (let t = 0; t < at; t += STEP) game.update(STEP);
  game.pointerDown!(0, 0);
  ck.require(`a tap at ${at}s changed the run`, !run.ended && game.peek().ending === 0 && run.score === 0);
}
// 2. A quick second tap after a drop does nothing.
{
  const { run, game } = fresh();
  dropAt(game, 0);
  for (let i = 0; i < 6; i++) game.update(STEP);
  game.pointerDown!(0, 0);
  ck.require("a second tap 0.1 s after a drop counted", run.score === 1 && game.peek().ending === 0);
}
// 3. Perfect: snaps, counts, buzzes, shows the label; the note waits for the miss.
{
  const { run, game } = fresh();
  dropAt(game, 3);
  const v = game.peek();
  ck.require("perfect drop did not snap", v.top.x === v.baseX && v.top.w === v.baseW);
  ck.require("perfect drop not counted", v.perfects === 1 && v.streak === 1 && run.buzzes.light === 1 && v.regrows === 0);
  ck.between("label time after a perfect", v.label, 0.79, 0.81);
  ck.require("note set before the miss", run.note === "");
  texts.length = 0; game.render(counting);
  ck.require("label 'Perfect' not drawn", texts.includes("Perfect"));
}
// 4. Cut: the overhang falls off.
{
  const { run, game } = fresh();
  dropAt(game, 22);
  const v = game.peek();
  ck.between("width after a 22 px cut", v.baseW - v.top.w, 21.9, 22.1);
  ck.require("cut made no scrap or kept a streak", v.scraps === 1 && v.streak === 0 && run.score === 1);
}
// 5. Regrowth starts at the second perfect in a row, by 8% of the base, clamped to the base column.
{
  const { game } = fresh();
  dropAt(game, 40); // top now sits against the right edge of the base column
  const narrowed = game.peek().top.w;
  dropAt(game, 0);
  ck.between("width after one perfect", game.peek().top.w - narrowed, -0.001, 0.001);
  dropAt(game, 0);
  const v = game.peek();
  ck.between("width gained by the second perfect in a row", v.top.w - narrowed, 0.08 * v.baseW - 0.001, 0.08 * v.baseW + 0.001);
  ck.between("regrown block clamped to the right edge of the column", v.top.x + v.top.w - (v.baseX + v.baseW), -0.001, 0.001);
  ck.require("regrowth not counted", v.regrows === 1 && v.streak === 2);
  texts.length = 0; game.render(counting);
  ck.require("label 'Perfect ×2' not drawn", texts.includes("Perfect ×2"));
  dropAt(game, 0);
  ck.between("third perfect grows again", game.peek().top.w - narrowed, 0.16 * v.baseW - 0.001, 0.16 * v.baseW + 0.001);
}
// 6. A perfect needs a quarter of the width; under 2 px of overlap is a miss.
{
  const { game } = fresh();
  const w0 = game.peek().baseW;
  dropAt(game, w0 - 16); // leaves a 16 px block
  ck.between("sliver width", game.peek().top.w, 15.9, 16.1);
  dropAt(game, 4.5); // inside 5 px but outside a quarter of 16 px
  ck.require("a 4.5 px offset on a 16 px block counted as perfect", game.peek().perfects === 0 && game.peek().score === 2);
  const { game: g2 } = fresh();
  dropAt(g2, g2.peek().baseW - 1.5, 1 / 6000); // first block comes from the right
  ck.require("1.5 px of overlap did not end the run", g2.peek().ending > 0 && g2.peek().score === 0);
}
// 7. Below 60 fps the window widens by half the extra travel: 6 px is a cut at 60 fps and a perfect at 30 fps.
for (const [dt, expected] of [[1 / 60, false], [1 / 30, true]] as const) {
  const { game } = fresh();
  dropAt(game, 6, dt);
  ck.require(`6 px at ${Math.round(1 / dt)} fps: perfect should be ${expected}`, (game.peek().perfects === 1) === expected);
}
// 8. Total miss: the block falls for 0.6 s, the run ends once, taps in between do nothing.
// The note stays "" through the hold (the pause screen can show during it) and is set just before end().
{
  const { run, game, ends } = fresh();
  miss(game);
  ck.require("a total miss did not start the hold", game.peek().ending > 0 && !run.ended && !game.peek().mover.visible);
  ck.require("note set at the miss, before the run ended", run.note === "");
  texts.length = 0; game.render(counting);
  ck.require("label drawn during the hold", !texts.some((s) => s.startsWith("Perfect")));
  let frames = 0;
  while (!run.ended && frames < 200) {
    game.pointerDown!(0, 0); game.update(STEP); frames++;
    if (!run.ended) fail("note set during the hold", run.note === "");
  }
  ck.between("frames between the miss and the end", frames, 35, 37);
  ck.require("end() not called exactly once", ends() === 1 && run.score === 0);
  ck.require("the run is not over after end()", game.peek().over && game.peek().ending === 0);
  ck.require(`no-perfect note: "${run.note}"`, run.note === "2 perfects in a row grow the block");
  for (let i = 0; i < 10; i++) { game.update(STEP); game.pointerDown!(0, 0); }
  ck.require("end() called again after the run ended", ends() === 1);
}
// 8b. Paused during the hold: the shell stops calling update, so the hold freezes; on resume it finishes and ends once.
{
  const { run, game, ends } = fresh();
  miss(game);
  for (let i = 0; i < 12; i++) game.update(STEP);
  const left = game.peek().ending;
  for (let i = 0; i < 30; i++) game.render(counting); // paused: renders may happen, updates do not; taps go to the overlay
  ck.require("the hold moved while paused", game.peek().ending === left && !run.ended && ends() === 0 && run.note === "");
  let frames = 0;
  while (!run.ended && frames < 200) { game.update(STEP); frames++; }
  ck.between("frames from resume to the end", frames, Math.ceil(left / STEP) - 1, Math.ceil(left / STEP) + 1);
  ck.require("end() not called exactly once after a pause in the hold", ends() === 1 && game.peek().over);
  ck.require(`note after a paused hold: "${run.note}"`, run.note === "2 perfects in a row grow the block");
}
function finish(run: { ended: boolean }, game: Game): void {
  for (let i = 0; i < 200 && !run.ended; i++) game.update(STEP);
}
{
  const { run, game } = fresh();
  dropAt(game, 0); dropAt(game, 20); dropAt(game, 0);
  miss(game); finish(run, game);
  ck.require(`one-perfect-at-a-time note: "${run.note}"`, run.note === "2 perfects · 2 in a row grow the block");
}
{
  const { run, game } = fresh();
  dropAt(game, 0); dropAt(game, 20);
  miss(game); finish(run, game);
  ck.require(`single-perfect note: "${run.note}"`, run.note === "1 perfect · 2 in a row grow the block");
}
{
  const { run, game } = fresh();
  dropAt(game, 0); dropAt(game, 0); dropAt(game, 0); dropAt(game, 20);
  miss(game); finish(run, game);
  ck.require(`streak note: "${run.note}"`, run.note === "3 perfects · best streak 3");
}
// 9. Scraps leave once below the screen, also with the camera raised.
{
  const { game } = fresh();
  for (let i = 0; i < 20; i++) dropAt(game, 0);
  dropAt(game, 10);
  ck.require("cut made no scrap", game.peek().scraps === 1 && game.peek().camera > 100);
  for (let i = 0; i < 60; i++) game.update(STEP);
  ck.require("a scrap below the screen was not removed", game.peek().scraps === 0);
}
// 10. Above the old top speed the perfect window keeps the same time: 5 px at 520 px/s.
{
  const { game } = fresh();
  for (let i = 0; i < 60 * 600 && game.peek().score < 80; i++) {
    const v = game.peek();
    if (v.mover.armed && Math.abs(offsetNow(v)) <= v.speed / 120) game.pointerDown!(0, 0);
    game.update(STEP);
  }
  const v = game.peek();
  ck.require("flawless player did not reach 80", v.score === 80);
  ck.between("tolerance at score 80", v.tolerance, (5 * v.speed) / 520 - 1e-6, (5 * v.speed) / 520 + 1e-6);
}
// 11. Determinism.
{
  const a = play("average", 5), b = play("average", 5);
  ck.require("same seed, different run", a.score === b.score && a.seconds === b.seconds);
}
// 12. Drawing and memory stay bounded on a very tall tower.
{
  const { run, game } = fresh();
  for (let i = 0; i < 60 * 900 && run.score < 300; i++) {
    const v = game.peek();
    if (v.mover.armed && Math.abs(offsetNow(v)) <= v.speed / 120) game.pointerDown!(0, 0);
    game.update(STEP);
  }
  fills = 0;
  game.render(counting);
  const v = game.peek();
  ck.require(`flawless player reached ${run.score}`, run.score === 300 && !run.ended);
  ck.between("fillRect calls in one frame at 300 blocks", fills, 5, 40);
  ck.require("blocks kept at 300", v.kept <= 40);
}
// 13. The menu picture: the same staged run as before.
{
  const { instance, over } = stagePreview(stackTower);
  const v = (instance as Game).peek();
  ck.require("preview run ended", !over);
  ck.require("preview is not the staged run", v.score === 9 && v.perfects === 5 && Math.abs(v.top.w - 182.517) < 0.01 && Math.abs(v.mover.x + 52.83) < 0.01);
}

// 14. What the player sees: the hint, the flash, the label's place, the colours.
{
  const hsl = /^hsl\((\d+) 70% (\d+)%\)$/;
  const { game } = fresh();
  game.update(STEP);
  let d = draw(game);
  ck.require("'Tap to drop' not drawn before the first drop", d.some((c) => c.text === "Tap to drop"));
  // Row 0 (the base) and the moving block: the same lightness, the hue one step on.
  const base = d.find((c) => c.kind === "rect" && c.x === game.peek().baseX && c.w === game.peek().baseW)?.style.match(hsl);
  const moving = d.find((c) => c.kind === "rect" && c.x === game.peek().mover.x)?.style.match(hsl);
  ck.require("base or moving block not drawn in a block colour", !!base && !!moving && base[2] === moving[2]);
  if (base && moving) ck.between("hue step between rows", (Number(moving[1]) - Number(base[1]) + 360) % 360, 8, 30);
  dropAt(game, 0);
  d = draw(game);
  const top = game.peek().top;
  ck.require("'Tap to drop' still drawn after the first drop", !d.some((c) => c.text === "Tap to drop"));
  ck.require("no white flash over the block after a perfect", d.some((c) => c.kind === "rect" && c.style.startsWith("rgba(255,255,255,") && c.x === top.x && c.w === top.w));
  for (let i = 0; i < 60; i++) game.update(STEP);
  d = draw(game);
  ck.require("the flash did not fade within 1 s", !d.some((c) => c.kind === "rect" && c.style.startsWith("rgba(255,255,255,")));
  // A cut piece is drawn darker than the blocks.
  dropAt(game, 20);
  game.update(STEP);
  d = draw(game);
  const blockLight = Number(moving?.[2]);
  const scrap = d.filter((c) => c.kind === "rect").map((c) => c.style.match(hsl)).find((m) => m && Number(m[2]) < blockLight);
  ck.require("no darker cut piece drawn after a cut", !!scrap);
}
// 15. On a narrow screen the "Perfect" label stays clear of both edges, even over a sliver at the edge of the column.
for (const side of [-1, 1]) {
  const { game } = fresh([320, 480]);
  const w0 = game.peek().baseW;
  // Each cut is made on the block's leading side: the first block comes in from the right, the second from the left.
  if (side < 0) dropAt(game, 0);
  dropAt(game, side * (w0 - 4)); // leaves a 4 px block at the left (-1) or right (+1) edge of the column
  const before = game.peek().perfects;
  dropAt(game, 0);
  const v = game.peek();
  ck.require(`sliver perfect on the ${side < 0 ? "left" : "right"} not counted`, v.perfects === before + 1 && v.streak === 1 && v.top.w < 5);
  const label = draw(game).find((c) => c.text === "Perfect");
  ck.require(`label not drawn over a ${side < 0 ? "left" : "right"} sliver`, !!label);
  if (label) ck.between(`label x over a ${side < 0 ? "left" : "right"} sliver`, label.x, 70, 320 - 70);
}
// 16. The still picture behind the pause screen leaves out the "Perfect" label; it is back once play resumes.
{
  const { game } = fresh();
  dropAt(game, 0);
  game.update(STEP);
  ck.require("label not drawn in play", draw(game).some((c) => c.text === "Perfect"));
  ck.require("label drawn in the still picture behind the pause screen", !draw(game).some((c) => c.text === "Perfect"));
  game.update(STEP);
  ck.require("label not drawn after resuming", draw(game).some((c) => c.text === "Perfect"));
}
// 17. The game-over tip fits one line on a 320 px screen: 34 characters measured 258 px in system-ui 16px, with 272 px free.
{
  const { run, game } = fresh();
  miss(game); finish(run, game);
  ck.between("characters in the no-perfect tip", run.note.length, 1, 34);
}

// ---------- players and bands ----------
const SEEDS = 12;
const SIZES: [number, number][] = [[360, 640], [390, 844], [430, 930]];
const BANDS: Record<string, { score: [number, number]; seconds: [number, number] }> = {
  random: { score: [1, 6], seconds: [3, 12] },
  "first-timer": { score: [4, 10], seconds: [6, 17] },
  careless: { score: [7, 15], seconds: [9, 23] },
  average: { score: [13, 25], seconds: [14, 33] },
  "double-tapper": { score: [13, 26], seconds: [14, 34] },
  good: { score: [19, 38], seconds: [18, 43] },
  skilled: { score: [29, 62], seconds: [25, 58] },
};
const medians: Record<string, Record<string, number>> = {};
let averageRegrowRuns = 0;
for (const size of SIZES) {
  for (const name of Object.keys(BANDS)) {
    const results = [];
    for (let seed = 1; seed <= SEEDS; seed++) results.push(play(name, seed, size));
    const score = spread(results.map((r) => r.score));
    const seconds = spread(results.map((r) => r.seconds));
    const zeros = results.filter((r) => r.score === 0).length;
    const regrown = results.filter((r) => r.regrows > 0).length;
    if (name === "average") averageRegrowRuns += regrown;
    if (report) console.log(`${size.join("x")} ${name.padEnd(14)} score ${score.low}/${score.median}/${score.high}  seconds ${seconds.low.toFixed(1)}/${seconds.median.toFixed(1)}/${seconds.high.toFixed(1)}  zeros ${zeros}  regrew ${regrown}/${SEEDS}`);
    ck.require(`${name} ${size.join("x")}: a run did not end`, results.every((r) => r.ended));
    ck.require(`${name} ${size.join("x")}: ${zeros} runs scored 0`, name === "random" ? zeros <= 1 : zeros === 0);
    ck.between(`${name} ${size.join("x")} median score`, score.median, ...BANDS[name]!.score);
    ck.between(`${name} ${size.join("x")} median seconds`, seconds.median, ...BANDS[name]!.seconds);
    (medians[size.join("x")] ??= {})[name] = score.median;
  }
}
const order = ["random", "first-timer", "careless", "average", "good", "skilled"];
for (const [size, m] of Object.entries(medians)) {
  for (let i = 1; i < order.length; i++) ck.require(`${size}: ${order[i]} should beat ${order[i - 1]} clearly`, m[order[i]!]! >= m[order[i - 1]!]! + 2);
  ck.require(`${size}: skilled should beat random by 10`, m.skilled! >= m.random! + 10);
}
ck.between("average runs with at least one regrowth (of 36)", averageRegrowRuns, 11, 36);

// Strong players: every run ends, at 60 and 120 fps; 30 fps keeps skill.
for (const fps of [60, 120]) {
  const results = [];
  for (let seed = 1; seed <= SEEDS; seed++) results.push(play("expert", seed, [390, 844], fps));
  const seconds = spread(results.map((r) => r.seconds));
  if (report) console.log(`expert ${fps}fps score ${spread(results.map((r) => r.score)).median} seconds ${seconds.low.toFixed(0)}/${seconds.median.toFixed(0)}/${seconds.high.toFixed(0)}`);
  ck.require(`expert ${fps}fps: a run did not end within 900 s`, results.every((r) => r.ended));
  ck.between(`expert ${fps}fps median seconds`, seconds.median, 40, fps === 60 ? 90 : 150);
}
{
  const results = [];
  for (let seed = 1; seed <= SEEDS; seed++) results.push(play("skilled", seed, [390, 844], 30));
  const median = spread(results.map((r) => r.score)).median;
  if (report) console.log(`skilled 30fps median ${median}`);
  ck.between("skilled 30fps median score", median, 39, 62);
}
// Blind or inhuman strategies stay far below attentive play.
for (const [name, ceiling] of [["spam", 8], ["reactor", 10]] as const) {
  const results = [];
  for (let seed = 1; seed <= SEEDS; seed++) results.push(play(name, seed, [390, 844], 60, 300));
  const median = spread(results.map((r) => r.score)).median;
  if (report) console.log(`${name} median ${median}`);
  ck.between(`${name} median score`, median, 0, ceiling);
}
for (const size of SIZES) {
  let best = 0;
  for (let i = 0; i <= 150; i++) {
    const beat = 0.5 + i * 0.01;
    const run = session(1, { width: size[0], height: size[1] });
    const game = createStackTower(run.env);
    let t = 0, next = beat;
    while (!run.ended && t < 200) { game.update(STEP); t += STEP; if (t >= next) { next += beat; game.pointerDown!(0, 0); } }
    best = Math.max(best, run.score);
  }
  if (report) console.log(`${size.join("x")} best fixed beat ${best}`);
  ck.between(`${size.join("x")} best fixed beat score`, best, 0, 8);
}

ck.finish();
