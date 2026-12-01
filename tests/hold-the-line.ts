// Headless test for Hold the Line.
//
// Plays the game from fixed seeds with scripted players and checks it in four
// parts:
// 0. Rules on a quiet field, at three sizes: aim matters, gates multiply,
//    deploy rate, taps and cancelled touches, enemy pace and speed, contact
//    distance; and the line's marks (the deploy tab never covers the label or
//    a pip) at five sizes.
// 1. Checked runs: every frame of a few full runs is checked against the
//    invariants (finite numbers, bounded collections, one end) and the rules
//    that only show up mid-run (health curve, bite, shove, rout, carry-over,
//    the wave-clear beat, the picker, the score, the line's repair after a
//    wave, which hint shows when, the canvas-call budget).
// 2. Bands: how long and how well scripted players do, pooled over the three
//    sizes, plus other frame rates (144, 120, 30, 20) and "always take this
//    card" policies. The light runs also check the line's repair, and every
//    wave started anywhere counts towards the share of x3 gates.
//    Small balance edits are pinned by the exact rules in part 1; the bands
//    guard the overall shape.
// 3. Determinism (drawing must not change a run) and the menu picture.
//
// The bots are not people: read the bands as an ordering (idle < parked <
// attack-only < attentive), not as what a player will score.
// Run with `--report` to print the numbers.

import { createHoldTheLine, holdTheLine, LINE_CAP, lineMarks, reinforceDetail, LINE_MAX, MAX_ENEMIES, MAX_FRIENDS, MAX_PARTICLES } from "../src/games/hold-the-line.ts";
import { stagePreview } from "../src/shell/preview.ts";
import { checker, report, session, STEP, stubContext } from "./support/harness.ts";

type View = ReturnType<ReturnType<typeof createHoldTheLine>["peek"]>;
const ck = checker("Hold the Line test");
const seen = new Set<string>();
function fail(label: string, ok: boolean): void {
  // Reported once per kind of failure: numbers in the label do not make it new.
  const kind = label.replace(/-?[\d.]+/g, "#");
  if (!ok && !seen.has(kind)) { seen.add(kind); ck.require(label, false); }
}
const SIZES = [[360, 640], [390, 844], [430, 930]] as const;
const WAVE_HP = 130, WAVE_GROWTH = 1.34, GRUNT_SPEED = 46, BRUTE_SPEED = 32, SHOVE = 80, SHOVE_RANGE = 120;
/** Health the line gets back after each cleared wave, after the pick; Reinforce adds 2 room and 4 health. */
const LINE_REPAIR = 1, REINFORCE_ROOM = 2, REINFORCE_HEAL = 4;
/** Gates after the first row of a wave are x3 this often, the rest x2. */
const X3_SHARE = 0.4;
/** Hints after wave 1 show for this long from the start of their wave. */
const HINT_TIME = 6, HINT_MIN = 7;
const CALL_BUDGET = 2600;
const basesIn = (wave: number) => (wave < 3 ? 1 : wave < 6 ? 2 : 3);
/** The first wave with two or more bases: the rout hint belongs there. */
let firstMulti = 1;
while (basesIn(firstMulti) < 2) firstMulti += 1;
const REINFORCE = "Reinforce the line";

// Scripted players. The finger is lifted when the picker opens, as the shell does.
type Bot = "idle" | "parked" | "attack" | "attentive";
const HANDS: Record<Bot, { reaction: number; speed: number }> = {
  idle: { reaction: 0.25, speed: 500 }, parked: { reaction: 0.25, speed: 500 },
  attack: { reaction: 0.3, speed: 450 }, attentive: { reaction: 0.25, speed: 500 },
};
function attackX(v: View): number {
  let base = v.bases[0];
  for (const b of v.bases) if (b.hp < base!.hp) base = b;
  if (!base) return v.width / 2;
  const gate = v.gates.find((g) => Math.abs(g.x + g.w / 2 - base!.x) < base!.halfWidth + g.w / 2);
  return gate ? Math.max(base.x - base.halfWidth, Math.min(base.x + base.halfWidth, gate.x + gate.w / 2)) : base.x;
}
function aimFor(bot: Bot, v: View): number | null {
  if (bot === "idle") return null;
  if (bot === "parked") return v.width / 2;
  if (bot === "attack") return attackX(v);
  let threat: View["enemies"][number] | null = null;
  for (const e of v.enemies) if (e.y > v.lineY * 0.6 && (!threat || e.y > threat.y)) threat = e;
  return threat ? threat.x : attackX(v);
}
const PICKS: Record<string, string> = { random: "", rapid: "Rapid deploy", siege: "Siege training", wide: "Wide gates", runners: "Gate runners", reinforce: REINFORCE };

interface Outcome { seconds: number; score: number; ended: boolean; fall5: number | null; fall7: number | null; offers: number }

// Reinforce says what it will do: it raises the line only below the cap.
function checkReinforceText(tag: string, lineMax: number, choices: { title: string; detail: string }[]): void {
  const card = choices.find((c) => c.title === REINFORCE);
  if (!card) return;
  fail(`${tag}: Reinforce at line max ${lineMax} reads "${card.detail}"`, lineMax < LINE_CAP ? /holds 2 more/.test(card.detail) : !/holds/.test(card.detail) && /health/.test(card.detail));
}

// The cap is rarely reached by the bots, so the card's text at the cap is checked directly too.
for (const max of [LINE_MAX, LINE_CAP - 2, LINE_CAP]) checkReinforceText(`line max ${max}`, max, [{ title: REINFORCE, detail: reinforceDetail(max) }]);

// After a cleared wave and its pick, the line gets LINE_REPAIR back, up to its maximum.
let repairsChecked = 0, hurtRepairs = 0, cappedRepairs = 0;
function checkRepair(tag: string, title: string, before: { lineHp: number; lineMax: number }, after: { lineHp: number; lineMax: number }, wave: number): void {
  const max = title === REINFORCE ? Math.min(LINE_CAP, before.lineMax + REINFORCE_ROOM) : before.lineMax;
  const healed = title === REINFORCE ? Math.min(max, before.lineHp + REINFORCE_HEAL) : before.lineHp;
  const want = Math.min(max, healed + LINE_REPAIR);
  fail(`${tag}: after wave ${wave} and ${title} the line is ${after.lineHp}/${after.lineMax}, expected ${want}/${max}`, after.lineHp === want && after.lineMax === max);
  repairsChecked += 1;
  if (healed < max) hurtRepairs += 1; else cappedRepairs += 1;
}

// Gate factors of every wave the runs start: the first row is always x2, later rows x3 at X3_SHARE.
let laterGates = 0, laterX3 = 0, firstRowX3 = 0, firstRows = 0;
const gateWaves = new Set<string>();
function countGates(key: string, v: View): void {
  if (gateWaves.has(key)) return;
  gateWaves.add(key);
  v.gates.forEach((g, row) => {
    if (row === 0) { firstRows += 1; firstRowX3 += g.factor === 3 ? 1 : 0; } else { laterGates += 1; laterX3 += g.factor === 3 ? 1 : 0; }
  });
}

// A run that is only watched every `reaction` seconds: cheap, for the bands.
let beatPeeks = 0;
async function playLight(bot: Bot, size: readonly [number, number], dt: number, seed: number, pick = "random", drawEveryFrame = false): Promise<Outcome> {
  const [W, H] = size;
  const run = session(seed, { width: W, height: H });
  const game = createHoldTheLine(run.env);
  let offers = 0;
  let picked: { title: string; lineHp: number; lineMax: number; wave: number } | null = null;
  run.env.choose = (_p, choices) => {
    offers += 1; run.questions += 1;
    const titles = choices.map((c) => c.title);
    if (game.peek().lineHp <= 5) { lowPickers += 1; fail(`${W}x${H} ${bot}: a line at 5 or less is not offered Reinforce`, titles.includes(REINFORCE)); }
    checkReinforceText(`${W}x${H} ${bot}`, game.peek().stats.lineMax, choices);
    const want = PICKS[pick] ? titles.indexOf(PICKS[pick]!) : -1;
    const index = want >= 0 ? want : Math.floor(run.answerRandom() * choices.length);
    const v = game.peek();
    picked = { title: titles[index]!, lineHp: v.lineHp, lineMax: v.stats.lineMax, wave: v.wave };
    return Promise.resolve(index);
  };
  let t = 0, finger: number | null = null, wanted: number | null = null, decideIn = 0, asked = 0;
  let hp5: number | null = null, hp7: number | null = null;
  while (!run.ended && t < 700) {
    decideIn -= dt;
    if (decideIn <= 0) {
      decideIn = HANDS[bot].reaction;
      const v = game.peek();
      wanted = aimFor(bot, v);
      if (!v.waiting && !v.clearing) countGates(`${W}x${H} ${dt} ${bot} ${pick} ${seed} ${drawEveryFrame} ${v.wave}`, v);
      if (v.clearing) { beatPeeks += 1; fail(`${W}x${H} ${bot}: enemies left on the field during the wave-clear beat`, v.enemies.length === 0); }
      // From the last time the line fell to 5 (or 7): healing can lift it back above.
      hp5 = v.lineHp > 5 ? null : hp5 ?? t;
      hp7 = v.lineHp > 7 ? null : hp7 ?? t;
    }
    if (run.questions !== asked) { asked = run.questions; if (finger !== null) game.pointerUp?.(finger, 0); finger = null; }
    if (wanted === null) { if (finger !== null) game.pointerUp?.(finger, 0); finger = null; }
    else if (finger === null) { finger = W / 2; game.pointerDown?.(finger, 0); }
    else { finger += Math.max(-HANDS[bot].speed * dt, Math.min(HANDS[bot].speed * dt, wanted - finger)); game.pointerMove?.(finger, 0); }
    game.update(dt);
    if (drawEveryFrame) game.render(stubContext);
    t += dt;
    if (run.questions !== asked) {
      await run.settle();
      const p = picked as { title: string; lineHp: number; lineMax: number; wave: number } | null;
      if (p) { const v = game.peek(); checkRepair(`${W}x${H} ${bot}`, p.title, p, { lineHp: v.lineHp, lineMax: v.stats.lineMax }, p.wave); picked = null; }
    }
  }
  game.render(stubContext);
  return { seconds: t, score: run.score, ended: run.ended, fall5: hp5 === null ? null : t - hp5, fall7: hp7 === null ? null : t - hp7, offers };
}

// A run checked on every frame.
let biteHintFrames = 0, routHintFrames = 0, hintFrames = 0;
let hitsChecked = 0, runnerHits = 0, shovesChecked = 0, lowPickers = 0, spawnsChecked = 0, calls = 0, peakCalls = 0, bitesSeen = 0, bruteBites = 0, beatFrames = 0, routsSeen = 0, keptSeen = 0, carries = 0;
const counting = new Proxy({}, { get: () => () => { calls += 1; return { addColorStop() {} }; }, set: () => true }) as unknown as CanvasRenderingContext2D;
async function playChecked(bot: Bot, size: readonly [number, number], dt: number, seed: number): Promise<Outcome> {
  const [W, H] = size;
  const tag = `${W}x${H} ${Math.round(1 / dt)}fps ${bot} seed ${seed}`;
  const run = session(seed, { width: W, height: H });
  const game = createHoldTheLine(run.env);
  let ends = 0;
  const end = run.env.end;
  run.env.end = () => { ends += 1; end(); };
  let expected = 0, offers = 0;
  let picked: { title: string; before: View["stats"]; lineHp: number; wave: number } | null = null;
  run.env.choose = (_p, choices) => {
    offers += 1; run.questions += 1;
    const v = game.peek();
    const titles = choices.map((c) => c.title);
    fail(`${tag}: picker offers ${choices.length} options`, choices.length >= 2 && choices.length <= 3);
    fail(`${tag}: picker offers fewer than 3 before wave 9`, v.wave >= 9 || choices.length === 3);
    fail(`${tag}: picker offers the same upgrade twice`, new Set(titles).size === titles.length);
    fail(`${tag}: an upgrade has no description`, choices.every((c) => c.title !== "" && c.detail !== ""));
    checkReinforceText(tag, v.stats.lineMax, choices);
    if (v.lineHp <= 5) lowPickers += 1;
    fail(`${tag}: a line at 5 or less is not offered Reinforce`, v.lineHp > 5 || v.stats.lineMax === LINE_CAP && v.lineHp === v.stats.lineMax || titles.includes(REINFORCE));
    fail(`${tag}: the field behind the picker is empty`, v.friends > 0 || v.wave === 1);
    expected += basesIn(v.wave);
    fail(`${tag}: score after wave ${v.wave} is ${run.score}, expected ${expected}`, run.score === expected && v.score === expected);
    const index = Math.floor(run.answerRandom() * choices.length);
    picked = { title: titles[index]!, before: v.stats, lineHp: v.lineHp, wave: v.wave };
    return Promise.resolve(index);
  };
  let t = 0, finger: number | null = null, wanted: number | null = null, decideIn = 0, asked = 0, frame = 0;
  let last = game.peek(), hp5: number | null = null, hp7: number | null = null;
  // Each base's next send is due pace x 0.975^sent after its last one (pace from the wave and the base count).
  const due = new Map<number, { at: number; gap: number }>();
  fail(`${tag}: wave 1 base health is not ${WAVE_HP}`, last.bases.length === 1 && last.bases[0]!.maxHp === WAVE_HP);
  while (!run.ended && t < 700) {
    decideIn -= dt;
    if (decideIn <= 0) { decideIn = HANDS[bot].reaction; wanted = aimFor(bot, last); }
    if (run.questions !== asked) { asked = run.questions; if (finger !== null) game.pointerUp?.(finger, 0); finger = null; }
    if (wanted === null) { if (finger !== null) game.pointerUp?.(finger, 0); finger = null; }
    else if (finger === null) { finger = W / 2; game.pointerDown?.(finger, 0); }
    else { finger += Math.max(-HANDS[bot].speed * dt, Math.min(HANDS[bot].speed * dt, wanted - finger)); game.pointerMove?.(finger, 0); }
    game.update(dt);
    t += dt; frame += 1;
    if (run.questions !== asked) await run.settle();
    const v = game.peek();
    if (frame % 30 === 0) { calls = 0; game.render(counting); peakCalls = Math.max(peakCalls, calls); }

    const nums = [v.time, v.wave, v.lineHp, ...v.friendList.flatMap((f) => [f.x, f.y]), ...v.bases.flatMap((b) => [b.x, b.hp]), ...v.gates.flatMap((g) => [g.x, g.y, g.w, g.vx]), ...v.enemies.flatMap((e) => [e.x, e.y, e.hp])];
    const finite = nums.every(Number.isFinite);
    fail(`${tag}: a number went NaN or infinite`, finite);
    if (!finite) break;
    fail(`${tag}: soldiers out of bounds`, v.friends <= MAX_FRIENDS && v.friendList.every((f) => f.y >= -11 && f.y <= v.lineY && f.x >= 0 && f.x <= W));
    fail(`${tag}: enemies over the cap`, v.enemies.length <= MAX_ENEMIES);
    fail(`${tag}: particles over the pool`, v.particles <= MAX_PARTICLES);
    fail(`${tag}: line health out of range`, v.lineHp >= 0 && v.lineHp <= v.stats.lineMax && v.stats.lineMax >= LINE_MAX && v.stats.lineMax <= LINE_CAP);
    fail(`${tag}: too many bases`, v.bases.length <= basesIn(v.wave));
    fail(`${tag}: a dead base is standing`, v.bases.every((b) => b.hp > 0));
    fail(`${tag}: a gate left the field`, v.gates.every((g) => g.x >= 7.99 && g.x + g.w <= W - 7.99 && g.factor >= 2 && g.factor <= 3));
    fail(`${tag}: gate rows closer than 30 px`, v.gates.every((g, i) => v.gates.every((o, j) => i === j || Math.abs(g.y - o.y) >= 30)));
    fail(`${tag}: an enemy is past the line or dead`, v.enemies.every((e) => e.y < v.lineY && e.hp > 0));
    fail(`${tag}: wide gates past the cap`, v.stats.gateWidth <= Math.min(170, W * 0.45) + 1e-9);
    fail(`${tag}: gate runners taken twice`, v.stats.runners <= 1);
    fail(`${tag}: enemy stats changed`, v.enemies.every((e) => e.bite === (e.brute ? 3 : 1) && e.r === (e.brute ? 12 : 6)));
    fail(`${tag}: time went backwards`, v.time >= last.time);
    fail(`${tag}: wave number jumped`, v.wave === last.wave || v.wave === last.wave + 1);
    fail(`${tag}: line health rose without a wave clear`, v.lineHp <= last.lineHp || v.wave > last.wave);
    fail(`${tag}: pause note is wrong`, run.ended ? /^Reached wave \d+$/.test(run.note) : /^Wave \d+ · line \d+\/\d+$/.test(run.note));

    // Hints: each says only what can be seen in its wave, for its time, never over the beat or the picker.
    fail(`${tag}: hintShown disagrees with the hint text`, v.hintShown === (v.hint !== ""));
    if (v.hint !== "") {
      hintFrames += 1;
      fail(`${tag}: a hint shows over the wave-clear beat or the picker`, !v.clearing && !v.waiting);
      fail(`${tag}: a wave ${v.wave} hint shows after ${v.waveTime.toFixed(2)} s`, v.wave === 1 || v.waveTime < HINT_TIME);
      fail(`${tag}: the wave-1 hint stays after ${v.time.toFixed(1)} s and a hit on the base`, v.wave !== 1 || v.time < HINT_MIN || v.bases.every((b) => b.hp === b.maxHp));
      fail(`${tag}: the wave-${v.wave} hint mentions fleeing`, !/flee|fled/i.test(v.hint) || (v.wave === firstMulti && v.bases.length >= 2));
      fail(`${tag}: the wave-2 hint does not say how to stop enemies`, v.wave !== 2 || /hurt/.test(v.hint) && /stop/.test(v.hint));
      fail(`${tag}: a hint shows in wave ${v.wave}`, v.wave <= 2 || v.wave === firstMulti);
    }
    if (!v.clearing && !v.waiting && v.waveTime < HINT_TIME - 1e-9) {
      if (v.wave === 2) { biteHintFrames += 1; fail(`${tag}: no wave-2 hint at ${v.waveTime.toFixed(2)} s`, /hurt/.test(v.hint)); }
      if (v.wave === firstMulti && v.bases.length >= 2) { routHintFrames += 1; fail(`${tag}: no rout hint in wave ${v.wave} at ${v.waveTime.toFixed(2)} s`, /flee/.test(v.hint)); }
    }

    if (v.wave > last.wave) {
      // A new wave: its bases follow the health curve, and carried soldiers have no gate credit.
      countGates(`checked ${tag} ${v.wave}`, v);
      const total = v.bases.reduce((s, b) => s + b.maxHp, 0);
      const count = basesIn(v.wave);
      fail(`${tag}: wave ${v.wave} base health is ${total}`, total === count * Math.round((WAVE_HP * WAVE_GROWTH ** (v.wave - 1)) / count));
      fail(`${tag}: carried soldiers keep old gate credit`, v.friendList.every((f) => f.used === 0));
      if (last.friends > 0) carries += 1;
      if (picked) {
        const p = picked as { title: string; before: View["stats"]; lineHp: number; wave: number };
        const s = v.stats, b = p.before;
        const changed = p.title === "Rapid deploy" ? s.deployRate > b.deployRate : p.title === "Siege training" ? s.siege > b.siege
          : p.title === "Wide gates" ? s.gateWidth > b.gateWidth : p.title === "Gate runners" ? s.runners === 1 && b.runners === 0
          : s.lineMax >= b.lineMax && v.lineHp > p.lineHp && (s.lineMax > b.lineMax || p.lineHp < b.lineMax);
        fail(`${tag}: picking ${p.title} changed nothing`, changed);
        checkRepair(tag, p.title, { lineHp: p.lineHp, lineMax: b.lineMax }, { lineHp: v.lineHp, lineMax: s.lineMax }, p.wave);
        picked = null;
      }
    } else if (!v.waiting && v.time > last.time) {
      const step = v.time - last.time;
      if (v.clearing) { beatFrames += 1; fail(`${tag}: enemies left on the field during the wave-clear beat`, v.enemies.length === 0); }
      const bitten = v.lineHp < last.lineHp;
      if (!v.clearing && !bitten) {
        // Every enemy walks at its own pace, straight down.
        for (const e of v.enemies) {
          const before = last.enemies.find((o) => o.id === e.id);
          if (before) fail(`${tag}: an enemy walks at the wrong speed`, Math.abs(e.y - before.y - (e.brute ? BRUTE_SPEED : GRUNT_SPEED) * step) < 1e-6 && e.x === before.x);
        }
      }
      if (bitten) {
        // The line loses exactly the bites of the enemies that reached it, then throws the rest clear.
        bitesSeen += 1;
        const arrived = last.enemies.filter((o) => !v.enemies.some((e) => e.id === o.id) && o.y + o.speed * step >= v.lineY);
        const bite = arrived.reduce((s, o) => s + o.bite, 0);
        if (arrived.some((o) => o.brute)) bruteBites += 1;
        fail(`${tag}: the line lost ${last.lineHp - v.lineHp}, the bites were ${bite}`, last.lineHp - v.lineHp === Math.min(last.lineHp, bite));
        fail(`${tag}: an enemy is still at the line after a bite`, v.enemies.every((e) => e.y < v.lineY - 30));
        if (arrived.length === 1 && !run.ended) {
          // Thrown back SHOVE at the line, half that at SHOVE_RANGE, measured after every enemy has walked.
          const push = (y: number) => (v.lineY - y < SHOVE_RANGE ? SHOVE * (1 - (v.lineY - y) / (2 * SHOVE_RANGE)) : 0);
          for (const e of v.enemies) {
            const before = last.enemies.find((o) => o.id === e.id);
            if (!before) continue;
            const walked = before.y + before.speed * step;
            const ok = Math.abs(e.y - (walked - push(walked))) < 1e-6;
            fail(`${tag}: an enemy was not thrown back by the shove rule`, ok);
            shovesChecked += push(walked) > 0 ? 1 : 0;
          }
        }
      }
      const fallen = last.bases.filter((b) => !v.bases.some((o) => o.id === b.id)).map((b) => b.id);
      if (fallen.length > 0 && v.bases.length > 0) {
        // Rout: what it sent from its half of the field flees; what is nearer the line keeps coming.
        const reach = v.baseY + 28 + 0.5 * (v.lineY - v.baseY - 28);
        for (const o of last.enemies) {
          if (!fallen.includes(o.from)) continue;
          const still = v.enemies.some((e) => e.id === o.id);
          if (o.y + o.speed * step <= reach - 2) { fail(`${tag}: an enemy of a fallen base did not flee`, !still); routsSeen += still ? 0 : 1; }
          if (o.y > reach + 2 && o.hp > 1) { keptSeen += still ? 1 : 0; }
        }
      }
    }
    if (v.wave === last.wave && !v.waiting && v.time > last.time && last.bases.length > 0) {
      // Base damage, exactly: on a frame where no base sends or falls and no
      // enemy is near the bases' front, each soldier that crosses the front in
      // front of a base takes siege off it, twice that for a soldier that used
      // two gates once Gate runners is taken. One already behind the front
      // (carried over from the wave before) never hits.
      const front = v.baseY + 28, step = v.time - last.time;
      const quiet = v.bases.length === last.bases.length && v.bases.every((b) => b.sent === last.bases.find((o) => o.id === b.id)?.sent)
        && last.enemies.every((e) => e.y > front + 40) && v.enemies.every((e) => e.y > front + 40);
      if (quiet) {
        for (const base of v.bases) {
          const before = last.bases.find((o) => o.id === base.id)!;
          let want = 0;
          for (const f of last.friendList) {
            if (f.y <= front || f.y - 150 * step > front || Math.abs(f.x - base.x) > base.halfWidth + 4) continue;
            const runner = last.stats.runners > 0 && (f.used & (f.used - 1)) !== 0;
            if (runner) runnerHits += 1;
            hitsChecked += 1;
            want += last.stats.siege * (runner ? 2 : 1);
          }
          fail(`${tag}: a base lost ${(before.hp - base.hp).toFixed(3)}, the soldiers crossing its front deal ${want.toFixed(3)}`, Math.abs(before.hp - base.hp - want) < 1e-6);
        }
      }
    }
    if (v.wave === last.wave) {
      for (const base of v.bases) {
        const before = last.bases.find((o) => o.id === base.id);
        if (!before || base.sent === before.sent) continue;
        const prev = due.get(base.id);
        if (prev) { spawnsChecked += 1; fail(`${tag}: a base sent after ${(v.time - prev.at).toFixed(3)} s, due ${prev.gap.toFixed(3)} s`, Math.abs(v.time - prev.at - prev.gap) <= dt + 1e-6); }
        const pace = 1.7 * (v.wave === 1 ? 1.5 : 0.94 ** (v.wave - 1)) * Math.sqrt(last.bases.length);
        due.set(base.id, { at: v.time, gap: Math.max(0.25, pace * 0.975 ** base.sent) });
      }
    }
    hp5 = v.lineHp > 5 ? null : hp5 ?? t;
    hp7 = v.lineHp > 7 ? null : hp7 ?? t;
    last = v;
  }
  fail(`${tag}: the run ended ${ends} times`, ends === (run.ended ? 1 : 0));
  game.render(stubContext);
  return { seconds: t, score: run.score, ended: run.ended, fall5: hp5 === null ? null : t - hp5, fall7: hp7 === null ? null : t - hp7, offers };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
function show(label: string, out: Outcome[]) {
  if (!report) return;
  const s = out.map((o) => o.score), t = out.map((o) => o.seconds);
  const f5 = out.flatMap((o) => (o.ended && o.fall5 !== null ? [o.fall5] : [])), f7 = out.flatMap((o) => (o.ended && o.fall7 !== null ? [o.fall7] : []));
  console.log(`${label.padEnd(34)} time med ${median(t).toFixed(0)}s (${Math.min(...t).toFixed(0)}-${Math.max(...t).toFixed(0)})  score mean ${mean(s).toFixed(1)} (${Math.min(...s)}-${Math.max(...s)})  line<=7->end ${median(f7).toFixed(0)}s  line<=5->end ${median(f5).toFixed(0)}s`);
}

// The limits that bound every collection.
ck.require("limits changed", MAX_FRIENDS === 380 && MAX_ENEMIES === 200 && MAX_PARTICLES === 96 && LINE_MAX === 10 && LINE_CAP === 16);

// 0. Rules on a quiet field.
function start(size: readonly [number, number], seed = 1) {
  const run = session(seed, { width: size[0], height: size[1] });
  return { run, game: createHoldTheLine(run.env) };
}
function steps(game: ReturnType<typeof createHoldTheLine>, seconds: number) {
  for (let t = 0; t < seconds - 1e-9; t += STEP) game.update(STEP);
}
for (const size of SIZES) {
  const tag = size.join("x");
  {
    const { game } = start(size); const b0 = game.peek().bases[0]!;
    game.pointerDown?.(20, 0); steps(game, 9);
    ck.require(`${tag}: soldiers aimed at empty ground hurt a base`, game.peek().bases[0]!.hp === b0.hp);
  }
  {
    const { game } = start(size); const b0 = game.peek().bases[0]!;
    game.pointerDown?.(b0.x, 0); steps(game, 9);
    const after = game.peek().bases[0];
    ck.require(`${tag}: soldiers aimed at a base do not hurt it`, !after || after.hp < b0.hp - 20);
  }
  {
    const through = start(size), around = start(size);
    const g0 = through.game.peek().gates[0]!;
    through.game.pointerDown?.(g0.x + g0.w / 2, 0); around.game.pointerDown?.(size[0] - 20, 0);
    steps(through.game, 4); steps(around.game, 4);
    ck.require(`${tag}: a gate does not multiply soldiers`, through.game.peek().madeByGates >= 10 && around.game.peek().madeByGates === 0);
    // The same at 20 fps: a soldier steps 7.5 px a frame and must still be counted through the gate.
    const slow = start(size);
    slow.game.pointerDown?.(g0.x + g0.w / 2, 0);
    for (let i = 0; i < 80; i++) slow.game.update(1 / 20);
    const fast = through.game.peek().madeByGates, low = slow.game.peek().madeByGates;
    ck.require(`${tag}: a gate made ${low} soldiers at 20 fps, ${fast} at 60 fps`, Math.abs(low - fast) <= 2);
  }
  {
    // Deploy rate: 7 a second, held at the edge where nothing removes them.
    const { game } = start(size);
    steps(game, 3);
    ck.require(`${tag}: soldiers deploy with no finger down`, game.peek().friends === 0);
    game.pointerDown?.(20, 0); steps(game, 2);
    ck.between(`${tag}: soldiers sent in 2 s of holding`, game.peek().friends, 14, 15);
  }
  {
    // A short tap sends one soldier; tapping never beats holding.
    const { game } = start(size);
    game.pointerDown?.(20, 0); game.update(STEP); game.pointerUp?.(20, 0);
    ck.require(`${tag}: a one-frame tap does not send exactly one soldier`, game.peek().friends === 1);
    // A tap that begins and ends between two frames still sends one.
    const quick = start(size);
    quick.game.pointerDown?.(20, 0); quick.game.pointerUp?.(20, 0); quick.game.update(STEP); quick.game.update(STEP);
    ck.require(`${tag}: a tap shorter than a frame sent ${quick.game.peek().friends} soldiers`, quick.game.peek().friends === 1);
    // A touch the shell cancels (pause, question, game over) before the next frame sends nothing on resume.
    const cancelled = start(size);
    cancelled.game.pointerDown?.(20, 0); cancelled.game.pointerCancel?.(); cancelled.game.update(STEP); cancelled.game.update(STEP);
    ck.require(`${tag}: a cancelled touch sent ${cancelled.game.peek().friends} soldiers`, cancelled.game.peek().friends === 0 && !cancelled.game.peek().holding);
    // A cancel ends a hold too, and the next real tap still sends one.
    cancelled.game.pointerDown?.(20, 0); steps(cancelled.game, 0.5); cancelled.game.pointerCancel?.();
    const held = cancelled.game.peek().friends;
    steps(cancelled.game, 0.5);
    cancelled.game.pointerDown?.(20, 0); cancelled.game.pointerUp?.(20, 0); cancelled.game.update(STEP);
    ck.require(`${tag}: after a cancel ${cancelled.game.peek().friends - held} soldiers came instead of one tap's`, cancelled.game.peek().friends === held + 1);
    const tapper = start(size), holder = start(size);
    holder.game.pointerDown?.(20, 0);
    // 3 s, so no soldier has left the top of the field yet.
    for (let i = 0; i < 30; i++) {
      tapper.game.pointerDown?.(20, 0);
      for (let k = 0; k < 3; k++) tapper.game.update(STEP);
      tapper.game.pointerUp?.(20, 0);
      for (let k = 0; k < 3; k++) tapper.game.update(STEP);
      for (let k = 0; k < 6; k++) holder.game.update(STEP);
    }
    ck.require(`${tag}: tapping sends more than holding`, tapper.game.peek().friends <= holder.game.peek().friends && tapper.game.peek().friends >= 15);
  }
  {
    // Enemy pace on wave 1: first at 1.4 s, then 1.7 x 1.5 x 0.975^sent apart.
    const { game } = start(size);
    const at: number[] = [];
    let count = 0;
    for (let t = 0; t < 7.5; t += STEP) {
      game.update(STEP);
      const v = game.peek();
      if (v.bases[0]!.sent > count) { count = v.bases[0]!.sent; at.push(v.time); }
    }
    const want = [1.4, 1.4 + 2.55 * 0.975, 1.4 + 2.55 * 0.975 + 2.55 * 0.975 ** 2];
    ck.require(`${tag}: wave 1 enemies come at ${at.map((x) => x.toFixed(2)).join(", ")} s`, at.length === 3 && at.every((x, i) => Math.abs(x - want[i]!) <= (i + 1) * STEP + 1e-9));
  }
  {
    // Contact: a soldier 17 px to the side of a grunt (12-22 px with the jitter) passes it;
    // one 3 px to the side stops it. Pressed once the grunt is below the gate.
    for (const [offset, kills] of [[17, false], [3, true]] as const) {
      const { game } = start(size);
      let v = game.peek();
      const gateY = v.gates[0]!.y + 20;
      for (let t = 0; t < 30 && !(v.enemies[0] && v.enemies[0].y > gateY + 40); t += STEP) { game.update(STEP); v = game.peek(); }
      const target = v.enemies[0]!;
      game.pointerDown?.(target.x + offset, 0);
      let hit = false;
      for (let t = 0; t < 2.5; t += STEP) {
        game.update(STEP);
        const e = game.peek().enemies.find((o) => o.id === target.id);
        if (!e || e.hp < target.hp) { hit = true; break; }
      }
      ck.require(`${tag}: a soldier ${offset} px from a grunt ${kills ? "missed" : "hit"} it`, hit === kills);
    }
  }
}

// The line's marks: the deploy tab never covers the "Line n/m" label or a
// health pip, wherever the thumb is, at line maximum 10 and at the cap. The
// label box is the room kept for it, LABEL_ROOM wide (the browser measures
// "Line 16/16" at 13 px under that), and 0.65 em above and below its middle.
type Box = { x0: number; x1: number; y0: number; y1: number };
const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
for (const size of [[320, 480], ...SIZES, [393, 873], [412, 915]] as const) {
  const tag = size.join("x");
  const { lineY } = start(size).game.peek();
  for (const max of [LINE_MAX, LINE_CAP]) {
    const m = lineMarks(size[0], lineY, max);
    const tabs = [m.tab.minAim, m.tab.maxAim].map((x) => ({ x0: x - m.tab.half, x1: x + m.tab.half, y0: m.tab.top, y1: m.tab.bottom }));
    const label = { x0: m.labelRight - m.labelRoom, x1: m.labelRight, y0: m.labelY - 0.65 * m.labelSize, y1: m.labelY + 0.65 * m.labelSize };
    const pips = Array.from({ length: max }, (_, i) => ({ x0: m.pipX + i * (m.pipW + m.pipGap), x1: m.pipX + i * (m.pipW + m.pipGap) + m.pipW, y0: m.pipY, y1: m.pipY + m.pipH }));
    ck.require(`${tag} line ${max}: the deploy tab meets the label or a pip`, tabs.every((t) => !meets(t, label) && pips.every((p) => !meets(t, p))));
    ck.require(`${tag} line ${max}: the pips meet the label or each other, or are too small`, m.pipW >= 6 && pips.every((p, i) => !meets(p, label) && (i === 0 || p.x0 >= pips[i - 1]!.x1)));
    ck.require(`${tag} line ${max}: the label is smaller than 13 px or off screen`, m.labelSize >= 13 && label.y1 < size[1] && label.x0 >= 0 && m.tab.minAim - m.tab.half >= 0 && m.tab.maxAim + m.tab.half <= size[0]);
  }
  // The game draws them where lineMarks says, the tab first, with the thumb at either edge.
  for (const x of [0, size[0]]) {
    const { game } = start(size);
    game.pointerDown?.(x, 0); game.update(STEP);
    const drawn: { name: string; args: unknown[]; font: string }[] = [];
    let font = "";
    const rec = new Proxy({}, {
      get: (_t, name) => (...args: unknown[]) => { drawn.push({ name: String(name), args, font }); return { addColorStop() {} }; },
      set: (_t, name, value) => { if (name === "font") font = String(value); return true; },
    }) as unknown as CanvasRenderingContext2D;
    game.render(rec);
    const m = lineMarks(size[0], lineY, LINE_MAX), aim = game.peek().aimX;
    const tab = drawn.findIndex((d) => d.name === "roundRect" && d.args[0] === aim - m.tab.half && d.args[1] === m.tab.top && d.args[2] === 2 * m.tab.half && d.args[3] === m.tab.bottom - m.tab.top);
    const text = drawn.findIndex((d) => d.name === "fillText" && /^Line \d+\/\d+$/.test(String(d.args[0])));
    const pipsAt = drawn.filter((d) => d.name === "fillRect" && d.args[1] === m.pipY && d.args[2] === m.pipW && d.args[3] === m.pipH);
    ck.require(`${tag} thumb at ${x}: the tab, label and pips are not drawn where lineMarks says, tab first`, tab >= 0 && text > tab
      && drawn[text]!.args[1] === m.labelRight && drawn[text]!.args[2] === m.labelY && drawn[text]!.font.startsWith(`700 ${m.labelSize}px`)
      && pipsAt.length === LINE_MAX && drawn.indexOf(pipsAt[0]!) > tab);
  }
}

// The wave-1 hint stays until the stream first reaches a base, however long that takes.
{
  const { game } = start(SIZES[1]);
  game.pointerDown?.(20, 0); steps(game, 30);
  ck.require("the wave-1 hint went before any base was hit", game.peek().hintShown && game.peek().wave === 1);
}

// 1. Checked runs.
const checked: Outcome[] = [];
for (const size of SIZES) for (const seed of [1, 2]) checked.push(await playChecked("attentive", size, STEP, seed));
checked.push(await playChecked("attack", SIZES[0], STEP, 3));
checked.push(await playChecked("attack", SIZES[2], STEP, 6));
checked.push(await playChecked("attentive", SIZES[1], 1 / 20, 4));
checked.push(await playChecked("parked", SIZES[1], 1 / 30, 5));
// Below the supported range: gate rows must still not overlap, and nothing may break.
checked.push(await playChecked("attentive", [320, 480], STEP, 1));
ck.require(`bites seen ${bitesSeen}, brute bites ${bruteBites}`, bitesSeen >= 40 && bruteBites >= 1);
ck.require(`mid-wave routs seen ${routsSeen}`, routsSeen >= 10);
ck.require(`enemies left alone by a rout seen ${keptSeen}`, keptSeen >= 1);
ck.require(`waves started with carried soldiers ${carries}`, carries >= 20);
ck.require(`wave-clear beat frames checked ${beatFrames}`, beatFrames >= 200);
ck.require(`shoves checked ${shovesChecked}`, shovesChecked >= 100);
ck.require(`base hits checked ${hitsChecked}, by gate runners ${runnerHits}`, hitsChecked >= 2000 && runnerHits >= 50);
ck.require(`enemy sends checked against their pace: ${spawnsChecked}`, spawnsChecked >= 500);
ck.require(`a frame drew ${peakCalls} canvas calls (budget ${CALL_BUDGET})`, peakCalls <= CALL_BUDGET);
ck.require(`hint frames checked ${hintFrames}: wave-2 ${biteHintFrames}, rout ${routHintFrames}`, biteHintFrames >= 1500 && routHintFrames >= 1500);
if (report) console.log(`checked runs: hint frames ${hintFrames} (wave-2 ${biteHintFrames}, rout ${routHintFrames})`);
if (report) console.log(`checked runs: base hits checked ${hitsChecked} (gate runners ${runnerHits}), shoves checked ${shovesChecked}, sends checked ${spawnsChecked}, bites ${bitesSeen} (brute ${bruteBites}), routs ${routsSeen}, kept ${keptSeen}, carries ${carries}, beat frames ${beatFrames}, peak canvas calls ${peakCalls}`);

// 2. Bands, pooled over the three sizes.
const SEEDS = 12;
async function pooled(bot: Bot, pick = "random", seeds = SEEDS, sizes: readonly (readonly [number, number])[] = SIZES, dt = STEP) {
  const out: Outcome[] = [];
  for (const size of sizes) for (let seed = 1; seed <= seeds; seed++) out.push(await playLight(bot, size, dt, seed, pick));
  return out;
}
const idle = await pooled("idle", "random", 2), parked = await pooled("parked", "random", 6);
const attack = await pooled("attack"), attentive = await pooled("attentive");
if (report) console.log(`pickers at line <= 5 so far: ${lowPickers}`);
show("idle (3 sizes)", idle); show("parked (3 sizes)", parked); show("attack-only (3 sizes)", attack); show("attentive (3 sizes)", attentive);
for (const [i, size] of SIZES.entries()) {
  const mine = attentive.slice(i * SEEDS, (i + 1) * SEEDS), theirs = attack.slice(i * SEEDS, (i + 1) * SEEDS);
  show(`attentive ${size.join("x")}`, mine); show(`attack-only ${size.join("x")}`, theirs);
  ck.require(`${size.join("x")}: attack-only scores as well as attentive`, mean(theirs.map((o) => o.score)) < mean(mine.map((o) => o.score)));
  ck.require(`${size.join("x")}: attack-only lasts as long as attentive`, median(theirs.map((o) => o.seconds)) < 0.85 * median(mine.map((o) => o.seconds)));
}
ck.require(`pickers seen with the line at 5 or less: ${lowPickers}`, lowPickers >= 10);
ck.between("idle survival (s)", median(idle.map((o) => o.seconds)), 28, 42);
ck.require("an idle run scored", idle.every((o) => o.score === 0));
ck.between("parked survival (s)", median(parked.map((o) => o.seconds)), 38, 60);
ck.require("a parked thumb broke no base, or more than 2", parked.every((o) => o.score >= 1 && o.score <= 2));
ck.between("attack-only survival (s)", median(attack.map((o) => o.seconds)), 110, 200);
ck.between("attentive survival (s)", median(attentive.map((o) => o.seconds)), 185, 270);
ck.between("attentive score (mean)", mean(attentive.map((o) => o.score)), 15, 21);
ck.require("an attentive run did not end", attentive.every((o) => o.ended));
const f5 = attentive.flatMap((o) => (o.fall5 !== null ? [o.fall5] : [])), f7 = attentive.flatMap((o) => (o.fall7 !== null ? [o.fall7] : []));
ck.between("attentive: line <=7 to the end (s, median)", median(f7), 9, 22);
ck.between("attentive: line <=5 to the end (s, median)", median(f5), 6, 16);
ck.require("attentive: a last stand longer than 45 s", f5.every((x) => x <= 45));
// Frame rates, at 390x844.
const at60 = attentive.slice(SEEDS, 2 * SEEDS);
for (const dt of [1 / 144, 1 / 120, 1 / 30, 1 / 20]) {
  const fps = Math.round(1 / dt);
  const runs = await pooled("attentive", "random", 8, [SIZES[1]], dt);
  const still = await pooled("idle", "random", 1, [SIZES[1]], dt);
  show(`attentive 390x844 at ${fps} fps`, runs);
  ck.require(`${fps} fps: attentive survival moved more than 25%`, Math.abs(median(runs.map((o) => o.seconds)) / median(at60.map((o) => o.seconds)) - 1) <= 0.25);
  ck.between(`${fps} fps idle survival (s)`, still[0]!.seconds, 35, 37);
}
// Upgrade policies, at 390x844: no card is a trap, none is the answer.
const byPick: Record<string, number> = {};
// Random picks at 390x844 are the attentive runs above (seeds 1-10), so they are reused, not replayed.
for (const pick of Object.keys(PICKS)) byPick[pick] = mean((pick === "random" ? at60.slice(0, 10) : await pooled("attentive", pick, 10, [SIZES[1]])).map((o) => o.score));
if (report) console.log("always prefer (mean score): " + Object.entries(byPick).map(([k, s]) => `${k} ${s.toFixed(1)}`).join(", "));
for (const [pick, score] of Object.entries(byPick)) ck.between(`always taking ${pick}, as a share of random picks`, score / byPick.random!, 0.65, 1.35);

// 3. Same seed, same run, drawn every frame or not; and the menu picture.
const a = at60[4]!; // seed 5 at 390x844, not drawn
const b = await playLight("attentive", SIZES[1], STEP, 5, "random", true);
ck.require("drawing changes how a seeded run plays", a.seconds === b.seconds && a.score === b.score);
if (report) console.log(`light runs: wave-clear beat peeks checked ${beatPeeks}`);
ck.require(`wave-clear beat peeks checked ${beatPeeks}`, beatPeeks >= 500);
if (report) console.log(`line repairs checked ${repairsChecked} (hurt ${hurtRepairs}, at the max ${cappedRepairs})`);
ck.require(`line repairs checked ${repairsChecked} (hurt ${hurtRepairs}, at the max ${cappedRepairs})`, hurtRepairs >= 100 && cappedRepairs >= 100);
// Gates, over every wave all the runs above started.
const x3 = laterX3 / Math.max(1, laterGates);
if (report) console.log(`gates: ${gateWaves.size} waves, first rows ${firstRows} (x3 ${firstRowX3}), later rows ${laterGates}, x3 share ${x3.toFixed(3)} (rule ${X3_SHARE})`);
ck.require(`a first-row gate was x3 (${firstRowX3} of ${firstRows})`, firstRows >= 1000 && firstRowX3 === 0);
// About 3000 gates: one standard deviation of the share is about 0.009, so 0.04 either side is over four.
ck.between(`share of x3 gates after the first row (${laterGates} gates)`, x3, +(X3_SHARE - 0.04).toFixed(2), +(X3_SHARE + 0.04).toFixed(2));
const { instance, over } = stagePreview(holdTheLine);
const pv = (instance as ReturnType<typeof createHoldTheLine>).peek();
ck.require("the preview ends the run", !over);
ck.require("the preview shows too few soldiers", pv.friends >= 15);
ck.require("the preview shows no enemy", pv.enemies.length >= 1);
ck.require("the preview shows no hit on the base", pv.bases.length === 1 && pv.bases[0]!.hp < pv.bases[0]!.maxHp * 0.8);
ck.require("the preview shows the hint", !pv.hintShown);
ck.finish("Hold the Line test passed.");
