import type { GameDef, GameEnv, GameInstance } from "../shell/types";
import { drawBox, drawDiamond, drawGate, drawPill, drawStrip, GROUND_STEP, makeView, traceBall, traceDiamond, tracePlate } from "./perspective.ts";
import * as look from "./squad-rush-look.ts";
import {
  biteAt,
  bossHpAt,
  BOSS_AT,
  BOSS_AT_FIRST,
  BOSS_WALK,
  capacityAt,
  CRATE_BASE,
  CROWD_WALK,
  DEALS,
  demandAt,
  DWELL,
  FAR_BEHIND,
  FAR_SCALE,
  FIRE_DELAY,
  FIRST_STRETCH,
  FIRST_VAULT_SLOT,
  FRAME_LOSS_MIN,
  FRAME_LOSS_SHARE,
  GATE_BEHIND,
  inflowAt,
  ITEM_FIRST,
  ITEM_GAP,
  ITEM_SPEED,
  LATE_FROM,
  LANE_HYST,
  LEVEL_MULT,
  MAX_UNITS,
  OPENING_TRAMPLE,
  PAD_GAP,
  POINTS,
  priceAt,
  RALLY_BASE,
  RALLY_PER_MIN,
  ramOf,
  reachOf,
  RECRUITS_BASE,
  RECRUITS_PER_SEC,
  SECOND_LOSS_MIN,
  SECOND_LOSS_SHARE,
  SQUAD_AT,
  START_UNITS,
  STEP_BONUS,
  STRETCH,
  SWARM_START,
  TRAVEL,
  VAULT_BASE,
  VAULT_FIRST_BASE,
  VAULT_SLOT,
  type LaneRole,
  type Reward,
} from "./squad-rush-rules.ts";

// Squad Rush on a three-lane road. The squad stands at the near end and fires
// straight up whichever lane its centre stands in; dragging sideways is the
// only control, and which lane the squad stands in is the whole game.
//
// Each lane has a role for a stretch of the run:
// - Recruit: a conveyor of +1 pads that add a soldier each to a squad standing
//   on them. In the opening stretch, while a crowd stands at the line, every
//   other pad is trampled and gives nothing (the pads dim to show it).
// - Vault: gold crates (cheap, a small upgrade shown on the box) and once a
//   stretch a vault (dear, the next weapon level) towing a green rally gate.
//   A box that rolls into the squad unbroken costs soldiers.
// - Swarm: a crowd fed from the far end. Fire shaves its front; when its
//   front reaches the line at the squad's feet, each enemy that spills over
//   takes a soldier, whichever lane the squad is in.
// At every stretch boundary the roles are dealt to the lanes again. What is
// already on the road keeps coming in its own lane, so a crowd that is no
// longer fed still walks in and has to be dealt with, and a seam rolls down
// the road to show where the new deal starts. Once a stretch a Colossus walks
// down the swarm lane; at the line it locks onto the squad and the two race
// until one of them is gone. Pressure grows without a ceiling, so every run
// ends, as a slide the player can see coming: no frame takes more than about
// 15% of the squad and no second more than about 5%.
//
// The crowd is simulated as one count per lane (its front is how full the
// lane is), not as separate enemies, so a frame costs about the same at any
// point of a run. Everything that affects play is drawn from env.random() on
// a fixed schedule (the opening deal, two draws per stretch boundary, one per
// vault-lane slot), so a seed gives every player the same world.
//
// The rules' numbers live in squad-rush-rules.ts, each with a comment on what
// it does, and the look in squad-rush-look.ts. tests/squad-rush.ts holds the
// scripted players that check how long each kind of player lasts.

export type { LaneRole, Reward } from "./squad-rush-rules.ts";
export { HINTS } from "./squad-rush-look.ts";

// Pool sizes. None of these is a rule; each only bounds a collection. No pool
// fills in any measured run (tests assert it); a full tracer or shard pool
// would only drop a picture for a frame.
const PADS = 16;
const ITEMS = 8;
const TRACERS = 64;
const SHARDS = 48;
/** One gain pill and one loss pill at most: a new gain or loss merges into the live pill of its sign. */
const FLOATERS = 2;
/**
 * Losses are counted in bins of 0.1 s. The one-second budget sums all 11 bins, which reach back between 1.0 and 1.1 s,
 * so every true one-second window is inside it; the red −N/s readout sums the newest 10.
 */
const DRAIN_BINS = 11;

// Label strings are cached per slot and keyed by the number shown, so a string
// is made only when that number changes. Slots: a price and a gate label per
// item, a count per crowd, the Colossus's health, the head count, the drain,
// and one per floater.
const LABEL_PRICE = 0;
const LABEL_GATE = ITEMS;
const LABEL_CROWD = 2 * ITEMS;
const LABEL_BOSS = LABEL_CROWD + 3;
const LABEL_COUNT = LABEL_BOSS + 1;
const LABEL_DRAIN = LABEL_COUNT + 1;
const LABEL_FLOAT = LABEL_DRAIN + 1;
const LABELS = LABEL_FLOAT + FLOATERS;

/** What the squad's fire found in a lane (aimKind). */
const AIM_NONE = 0;
const AIM_CROWD = 1;
const AIM_BOX = 2;
const AIM_COLOSSUS = 3;

interface Pad {
  live: boolean;
  lane: number;
  /** World y of its near edge; it arrives at y >= FIELD. */
  y: number;
}

interface Item {
  /** Its index in the pool, which is also its label slot. */
  slot: number;
  live: boolean;
  kind: "crate" | "vault" | "gate";
  lane: number;
  /** World y of its near face (a gate: where it stands). It reaches the squad at y >= FIELD. */
  y: number;
  hp: number;
  /** A crate: its upgrade. A vault: "level", or "rally" once the weapon is at level 5. Fixed at spawn. */
  reward: Reward;
  /** A gate: soldiers it adds. A vault: the value of the gate it tows. */
  value: number;
  /** Counts down; the box is drawn lit while it is above 0 (see look.FLICKER_ON). */
  flash: number;
}

interface Crowd {
  /** Whole enemies. */
  count: number;
  /** World y of the crowd's back edge: 0 while it is fed, walking towards the line once it is not. */
  back: number;
  /** Damage already dealt to its front enemy. */
  wound: number;
}

interface Colossus {
  /** Which Colossus of the run, from 1. */
  n: number;
  lane: number;
  /** World x it is drawn at: its lane's middle while walking, then easing onto the squad. */
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  locked: boolean;
  /** Seconds since it locked on. */
  race: number;
  flash: number;
}

interface Tracer {
  live: boolean;
  x: number;
  /** World y of its head; its tail is burstLength() behind (nearer the squad). */
  y: number;
  /** World y where its rounds disappear, just short of its target; the tracer is gone once its tail gets there. */
  stop: number;
}

interface Shard {
  life: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Index into look.SHARD_COLOURS: 0 enemy, 1 soldier, 2 gold. */
  tone: number;
}

interface Floater {
  /** Its index in the pool, used as its label slot. */
  slot: number;
  life: number;
  /** Run time when it started counting; it stops merging look.FLOATER_MERGE seconds later. */
  born: number;
  /** Soldiers gained (positive) or lost (negative). */
  amount: number;
}

/** What tests can read through peek(). It is built fresh on each call; the game itself never calls it. */
export interface SquadRushView {
  time: number;
  units: number;
  score: number;
  squadX: number;
  squadY: number;
  width: number;
  /** World y of the line (equals squadY). */
  field: number;
  /** World px per second the ground carries pads. */
  ground: number;
  edges: [number, number, number, number];
  /** Roles dealt for the current stretch (where new things spawn). */
  roles: [LaneRole, LaneRole, LaneRole];
  /** Roles as the squad sees them at the line: the previous deal until the seam reaches the line. */
  rolesAtLine: [LaneRole, LaneRole, LaneRole];
  stretch: number;
  stretchLeft: number;
  /** World y of the seam travelling down the road, or -1. */
  seamY: number;
  lane: number;
  laneTime: number;
  dps: number;
  /** Weapon level, 1..5. */
  level: number;
  swarm: { hp: number; inflow: number; cap: number; spacing: number; demand: number };
  /** By lane; front is -1 when the lane holds no crowd. */
  crowds: { count: number; back: number; front: number; fed: boolean }[];
  boss: { lane: number; y: number; hp: number; maxHp: number; bite: number; locked: boolean; n: number } | null;
  items: { kind: Item["kind"]; lane: number; y: number; hp: number; value: number; reward: Reward; speed: number }[];
  pads: { lane: number; y: number }[];
  /** Soldiers lost over the last second, as the red readout shows it. */
  drain: number;
  stats: {
    kills: number;
    padGain: number;
    /** Pads the squad stood on that were trampled and gave nothing (OPENING_TRAMPLE). */
    trampled: number;
    rallyGain: number;
    recruitGain: number;
    breachLoss: number;
    bossLoss: number;
    ramLoss: number;
    bosses: number;
    bossKills: number;
    crates: number;
    vaults: number;
    /** The frame that lost the largest share of its loss budget: soldiers it took, the squad it started with, when. */
    worstHit: number;
    worstHitOf: number;
    worstHitAt: number;
  };
  /** A crowd stands at the line in the first stretch: only every other pad counts, and pads are drawn dim. */
  trampling: boolean;
  /**
   * Live entries per pool; overflow counts pad and item spawns skipped because the pool was full, and dropped the
   * tracers and shards not shown because theirs was full (neither happens in any measured run; tests assert it).
   */
  pools: { pads: number; items: number; tracers: number; shards: number; floaters: number; overflow: number; dropped: number };
  /** env.random() draws so far. */
  draws: number;
}

/**
 * Test hook, the second argument of createSquadRush (the shell never passes
 * it): a bigger starting squad and a damage multiplier, so a test can drive a
 * run far past where honest play ends and check that it still ends.
 */
export interface SquadRushTest {
  startUnits?: number;
  damage?: number;
}

export function createSquadRush(env: GameEnv, test: SquadRushTest = {}): GameInstance & { peek(): SquadRushView } {
  const damageMult = test.damage ?? 1;
  const { width, height } = env;
  const squadY = Math.round(height * SQUAD_AT);
  /** World y of the line, and so the length of the road from its far end. */
  const field = squadY;
  const view = makeView(width, squadY, 78, FAR_SCALE);
  /** World px per second the ground (pads, the seam) moves. */
  const ground = field / TRAVEL;
  const edges: [number, number, number, number] = [0, width / 3, (2 * width) / 3, width];
  const laneW = width / 3;
  const hyst = laneW * LANE_HYST;
  /** Where lane floors and fed crowds start: beyond the far end, near the top of the screen (rules: FAR_BEHIND). */
  const far = -field * FAR_BEHIND;
  const mid = (lane: number) => (lane + 0.5) * laneW;

  let draws = 0;
  /** The only way the game reads env.random(); see the schedule in the header. */
  function draw(): number {
    draws += 1;
    return env.random();
  }

  // The deal for the first stretch is the run's first draw.
  const roles: [LaneRole, LaneRole, LaneRole] = [...DEALS[Math.min(5, Math.floor(draw() * 6))]!];
  const rolesAtLine: [LaneRole, LaneRole, LaneRole] = [...roles];
  let stretch = 0;
  let stretchLeft = FIRST_STRETCH;
  let seamY = -1;

  let units = Math.min(MAX_UNITS, test.startUnits ?? START_UNITS);
  let squadX = width / 2;
  /** The finger's x while it grips the squad, else null. The drag is relative: the squad moves as much as the finger. */
  let dragX: number | null = null;
  let lane = 1;
  /** Seconds the squad has been in `lane`; it starts settled. */
  let laneTime = 1;
  let level = 1;
  let rateMult = 1;
  let powerMult = 1;
  let rateTaken = 0;
  let powerTaken = 0;

  let time = 0;
  let score = 0;
  let shownScore = -1;
  let ended = false;
  /** How far the ground has scrolled, modulo GROUND_STEP, for the moving cross lines. */
  let scroll = 0;
  let inflowDue = 0;
  let padDue = 0;
  let itemIn = ITEM_FIRST;
  let itemIndex = 0;
  let bossIn = BOSS_AT_FIRST;
  /** This stretch's Colossus has not come yet. */
  let bossOwed = true;
  let boss: Colossus | null = null;
  let biteDue = 0;
  let hurt = 0;
  let hurtCool = 0;
  let buzzCool = 0;
  let toast = "";
  let toastFor = 0;
  /** A crowd stands at the line in the first stretch, so only every other pad counts (and pads are drawn dim). */
  let trampling = false;
  /** The "half the recruits" line has been shown once this run. */
  let trampledOnce = false;
  /** Flips on each pad that arrives while trampling: the first counts, the next is trampled, and so on. */
  let trampleNext = false;
  let overflow = 0;
  let dropped = 0;
  const drainBins = new Float64Array(DRAIN_BINS);
  let drainTick = 0;
  const stats: SquadRushView["stats"] = { kills: 0, padGain: 0, trampled: 0, rallyGain: 0, recruitGain: 0, breachLoss: 0, bossLoss: 0, ramLoss: 0, bosses: 0, bossKills: 0, crates: 0, vaults: 0, worstHit: 0, worstHitOf: 0, worstHitAt: 0 };
  // The frame's loss budget (rules: FRAME_LOSS_SHARE), and the worst share of it any frame used, for the tests.
  let worstRatio = 0;
  let frameLoss = 0;
  let frameStart = units;
  let frameBudget = FRAME_LOSS_MIN;
  /** What the rolling one-second budget (rules: SECOND_LOSS_SHARE) leaves for this frame. */
  let secondBudget = SECOND_LOSS_MIN;

  const crowds: Crowd[] = [0, 1, 2].map(() => ({ count: 0, back: 0, wound: 0 }));
  crowds[roles.indexOf("swarm")]!.count = SWARM_START;
  const pads: Pad[] = Array.from({ length: PADS }, () => ({ live: false, lane: 0, y: 0 }));
  const items: Item[] = Array.from({ length: ITEMS }, (_, slot) => ({ slot, live: false, kind: "crate" as Item["kind"], lane: 0, y: 0, hp: 0, reward: "recruits" as Reward, value: 0, flash: 0 }));
  const tracers: Tracer[] = Array.from({ length: TRACERS }, () => ({ live: false, x: 0, y: 0, stop: 0 }));
  const shards: Shard[] = Array.from({ length: SHARDS }, () => ({ life: 0, x: 0, y: 0, vx: 0, vy: 0, tone: 0 }));
  const floaters: Floater[] = Array.from({ length: FLOATERS }, (_, slot) => ({ slot, life: 0, born: 0, amount: 0 }));
  let tracerDue = 0;
  /** Counter feeding look.scatter for cosmetic spread; no rule reads it. */
  let cosmetic = 0;

  // The first frame shows something in every lane: pads to the horizon, a
  // small crowd, and a cheap crate that holds recruits (the first thing broken
  // pays out in the head count).
  {
    const recruit = roles.indexOf("recruit");
    let index = 0;
    // Where the conveyor's pads already are: one at the far end (y = 0) and one every PAD_GAP nearer, so that the
    // first one spawned (at y = 0 once this one has rolled one PAD_GAP) keeps the spacing even from the first frame.
    for (let y = 0; y < field && index < PADS; y += field * PAD_GAP) {
      const pad = pads[index++]!;
      pad.live = true;
      pad.lane = recruit;
      pad.y = y;
    }
    place(items[0]!, "crate", roles.indexOf("vault"), field * 0.3, priceAt(CRATE_BASE, 0), "recruits", 0);
  }

  function laneOf(x: number): number {
    return x < edges[1] ? 0 : x < edges[2] ? 1 : 2;
  }
  /** Hit points of one enemy now: the demand spread over the inflow. */
  function enemyHp(): number {
    return demandAt(time) / inflowAt(time);
  }
  /** World distance between enemies in a crowd now. */
  function spacing(): number {
    return field / capacityAt(time);
  }
  function frontOf(crowd: Crowd): number {
    return Math.min(field, crowd.back + crowd.count * spacing());
  }
  function bite(): number {
    return boss ? biteAt(boss.n, time, boss.race) : 0;
  }
  function dps(): number {
    return units * LEVEL_MULT[level - 1]! * rateMult * powerMult * damageMult;
  }
  function itemSpeed(): number {
    return ground * ITEM_SPEED;
  }
  /** World length of a tracer, tail to head: a burst's rounds, look.BURST_ROUND of the shot's length each, spaced look.BURST_SPACING of it apart. Drawing only. */
  function burstLength(): number {
    return look.SHOT_LOOK[level - 1]!.length * (look.BURST_ROUND + (look.burstRounds(units) - 1) * look.BURST_SPACING);
  }
  function place(item: Item, kind: Item["kind"], where: number, y: number, hp: number, reward: Reward, value: number): void {
    item.live = true;
    item.kind = kind;
    item.lane = where;
    item.y = y;
    item.hp = hp;
    item.reward = reward;
    item.value = value;
    item.flash = 0;
  }
  /** A target under fire flashes briefly about four times a second, not continuously. */
  function flicker(target: { flash: number }): void {
    if (target.flash <= look.FLICKER_OFF) target.flash = look.FLICKER_ON;
  }
  function say(text: string): void {
    toast = text;
    toastFor = look.TOAST_SECONDS;
  }
  function buzz(kind: "light" | "heavy"): void {
    if (kind === "light" && buzzCool > 0) return;
    buzzCool = look.BUZZ_COOLDOWN;
    env.buzz(kind);
  }
  function shard(x: number, y: number, tone: number, spread: number): void {
    for (let at = 0; at < shards.length; at++) {
      const piece = shards[at]!;
      if (piece.life > 0) continue;
      cosmetic += 1;
      piece.life = look.SHARD_LIFE;
      piece.x = x;
      piece.y = y;
      piece.vx = (look.scatter(cosmetic) - 0.5) * spread;
      piece.vy = -40 - look.scatter(cosmetic + 7) * spread;
      piece.tone = tone;
      return;
    }
    dropped += 1;
  }
  function float(amount: number): void {
    // A new gain grows the live gain pill and a new loss the live loss pill, so two pills of one sign never exist.
    // A pill counts for at most look.FLOATER_MERGE seconds and then starts again from the new amount, so during a
    // long drain it shows about one second's loss, as the red -N/s readout does, instead of growing without end.
    for (let at = 0; at < floaters.length; at++) {
      const floater = floaters[at]!;
      if (floater.life > 0 && amount * floater.amount > 0) {
        if (time - floater.born < look.FLOATER_MERGE) floater.amount += amount;
        else {
          floater.amount = amount;
          floater.born = time;
        }
        floater.life = look.FLOATER_LIFE;
        return;
      }
    }
    let free = floaters[0]!;
    for (let at = 0; at < floaters.length; at++) {
      const floater = floaters[at]!;
      if (floater.life <= 0) free = floater;
    }
    if (free.life > 0) for (let at = 0; at < floaters.length; at++) {
      const floater = floaters[at]!;
      if (floater.life < free.life) free = floater;
    }
    free.life = look.FLOATER_LIFE;
    free.born = time;
    free.amount = amount;
  }
  /** Adds up to `count` soldiers (never past MAX_UNITS); returns how many joined. */
  function gain(count: number): number {
    const added = Math.max(0, Math.min(MAX_UNITS, units + count) - units);
    units += added;
    if (added > 0) float(added);
    return added;
  }
  /**
   * Takes up to `count` soldiers, never more in one frame than the frame's
   * budget nor in one second than the second's; returns how many it took.
   * Callers book only what was taken: a bite over the budget stays owed,
   * enemies over it stay at the line, and a ram over it is forgiven. Every
   * caller then checks dead().
   */
  function lose(count: number): number {
    const lost = Math.min(units, count, frameBudget - frameLoss, secondBudget - frameLoss);
    if (lost <= 0) return 0;
    units -= lost;
    frameLoss += lost;
    const bin = drainTick % DRAIN_BINS;
    drainBins[bin] = drainBins[bin]! + lost;
    float(-lost);
    if (hurtCool <= 0) {
      hurt = look.HURT_SECONDS;
      hurtCool = look.HURT_EVERY;
    }
    for (let index = 0; index < Math.min(lost, look.SHARDS_PER_LOSS); index++) shard(squadX, squadY, 1, 60);
    buzz("light");
    return lost;
  }
  /** The losses of the newest 10 drain bins (the last 0.9 to 1.0 s), for the red −N/s readout. */
  function drainShown(): number {
    let drain = 0;
    for (let index = 0; index < DRAIN_BINS; index++) if (index !== (drainTick + 1) % DRAIN_BINS) drain += drainBins[index]!;
    return drain;
  }
  /** Records the frame's loss against its limit, max(3, 15% of the squad), for the tests. */
  function noteHit(): void {
    const ratio = frameLoss / Math.max(FRAME_LOSS_MIN, FRAME_LOSS_SHARE * frameStart);
    if (ratio > worstRatio) {
      worstRatio = ratio;
      stats.worstHit = frameLoss;
      stats.worstHitOf = frameStart;
      stats.worstHitAt = time;
    }
  }
  /** Ends the run once the squad is gone: score, then the note, then end. */
  function dead(): boolean {
    if (units > 0) return false;
    noteHit();
    ended = true;
    const seconds = Math.floor(time);
    // The score was last set when it last changed; set it here only if this frame changed it.
    if (score !== shownScore) {
      shownScore = score;
      env.setScore(score);
    }
    env.setNote(`Survived ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
    env.end();
    return true;
  }
  function freePad(): Pad | null {
    for (let at = 0; at < pads.length; at++) {
      const pad = pads[at]!;
      if (!pad.live) return pad;
    }
    overflow += 1;
    return null;
  }
  function freeItem(): Item | null {
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live) return item;
    }
    overflow += 1;
    return null;
  }

  /**
   * Deals the roles again at a stretch boundary, with two draws, always: the
   * swarm moves to one of the other two lanes (first draw), and recruit and
   * vault take the two lanes left in either order (second draw). The boundary
   * fell `late` seconds before the end of this frame of `dt`; the new
   * stretch's clocks start from it, so boundaries, slots and the Colossus come
   * at the same run times whatever the step size.
   */
  function newStretch(late: number, dt: number): void {
    const r1 = draw();
    const r2 = draw();
    for (let index = 0; index < 3; index++) rolesAtLine[index] = roles[index]!;
    const old = roles.indexOf("swarm");
    // The two lanes other than `old`, in index order, then the two other than the new swarm lane.
    const swarm = r1 < 0.5 ? (old === 0 ? 1 : 0) : old === 2 ? 1 : 2;
    const low = swarm === 0 ? 1 : 0;
    const high = swarm === 2 ? 1 : 2;
    roles[swarm] = "swarm";
    roles[low] = r2 < 0.5 ? "recruit" : "vault";
    roles[high] = r2 < 0.5 ? "vault" : "recruit";
    stretch += 1;
    stretchLeft = STRETCH - late;
    // Both clocks are counted down by this frame's whole dt in step 3, so they start dt - late ahead.
    itemIn = ITEM_FIRST - late + dt;
    itemIndex = 0;
    bossIn = BOSS_AT - late + dt;
    bossOwed = true;
    // The new swarm lane starts empty: whatever was there has long since walked in (a leftover crowd spills at 5 or more
    // a second after about 14 s of walking, so none lasts a 40 s stretch). A fed crowd is measured from the far end,
    // as it is drawn, so its back is reset even if a leftover were still there; otherwise it would stay frozen.
    const fresh = crowds[swarm]!;
    fresh.back = 0;
    if (fresh.count < 1) {
      fresh.count = 0;
      fresh.wound = 0;
    }
    say("New lanes ahead!");
  }

  /** Fills the vault lane's next slot: the stretch's vault, or a crate. */
  function spawnItem(): void {
    const vaultLane = roles.indexOf("vault");
    // A crate's reward is drawn for every slot, even the vault's or with a full pool, so the draws never depend on play.
    const roll = draw();
    const item = freeItem();
    if (!item) return;
    if (itemIndex === (stretch === 0 ? FIRST_VAULT_SLOT : VAULT_SLOT)) {
      place(item, "vault", vaultLane, 0, priceAt(stretch === 0 ? VAULT_FIRST_BASE : VAULT_BASE, time), level < 5 ? "level" : "rally", Math.round(RALLY_BASE + (RALLY_PER_MIN * time) / 60));
    } else {
      place(item, "crate", vaultLane, 0, priceAt(CRATE_BASE, time), roll < 1 / 3 ? "recruits" : roll < 2 / 3 ? "rate" : "power", 0);
    }
  }

  /** Pays out a box broken this frame: what its face showed, at once. */
  function grant(item: Item): void {
    for (let index = 0; index < look.SHARDS_PER_BOX; index++) shard(mid(item.lane), item.y, 2, 120);
    if (item.kind === "crate") {
      stats.crates += 1;
      score += POINTS.crate;
      if (item.reward === "rate") {
        rateMult *= 1 + STEP_BONUS / (1 + 0.5 * rateTaken++);
        say("Faster fire!");
      } else if (item.reward === "power") {
        powerMult *= 1 + STEP_BONUS / (1 + 0.5 * powerTaken++);
        say("Heavier shots!");
      } else {
        const joined = gain(Math.round(RECRUITS_BASE + RECRUITS_PER_SEC * time));
        stats.recruitGain += joined;
        // A full squad (MAX_UNITS) takes no one: say so rather than "+0 joined!".
        say(joined > 0 ? `+${joined} joined!` : "Squad full!");
      }
    } else {
      stats.vaults += 1;
      score += POINTS.vault;
      let value = item.value;
      // The reward was fixed at spawn and is what the vault showed. Only one vault is ever on the road (they are
      // 40 s apart and take 12 s to arrive), so it also agrees with the level now.
      if (item.reward === "level") {
        level = Math.min(5, level + 1);
        say(`Weapon level ${level}!`);
      } else {
        value *= 2;
        say("Double rally!");
      }
      const gate = freeItem();
      if (gate) place(gate, "gate", item.lane, item.y - field * GATE_BEHIND, 0, "rally", value);
    }
    buzz("heavy");
  }

  // What targetIn() found, kept in closure variables so that no object is made per frame.
  let aimKind = AIM_NONE;
  let aimY = 0;
  let aimItem: Item | null = null;
  /** Finds the nearest thing the squad's fire would hit in a lane: a crowd's front, an unbroken box on screen, or a walking Colossus. Gates are never hit. */
  function targetIn(where: number): void {
    aimKind = AIM_NONE;
    aimY = -Infinity;
    aimItem = null;
    const crowd = crowds[where]!;
    if (crowd.count >= 1) {
      aimKind = AIM_CROWD;
      aimY = frontOf(crowd);
    }
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live || item.kind === "gate" || item.lane !== where || item.hp <= 0 || item.y < 0 || item.y <= aimY) continue;
      aimKind = AIM_BOX;
      aimY = item.y;
      aimItem = item;
    }
    if (boss && !boss.locked && boss.lane === where && boss.y > aimY) {
      aimKind = AIM_COLOSSUS;
      aimY = boss.y;
      aimItem = null;
    }
  }

  // One frame, in a fixed order (fire before breach, payouts before rams, rams last).
  function update(dt: number): void {
    if (ended) return;
    // The shell clamps a frame's step from above only; a negative step (a clock that went back) is treated as no time.
    dt = Math.max(0, dt);
    time += dt;
    scroll = (scroll + ground * dt) % GROUND_STEP;
    hurt = Math.max(0, hurt - dt);
    hurtCool = Math.max(0, hurtCool - dt);
    buzzCool = Math.max(0, buzzCool - dt);
    toastFor = Math.max(0, toastFor - dt);
    frameLoss = 0;
    frameStart = units;
    frameBudget = Math.max(FRAME_LOSS_MIN, Math.floor(FRAME_LOSS_SHARE * units));
    // Clear the drain bins passed since the last 0.1 s tick.
    const tick = Math.floor(time * 10);
    for (let next = drainTick + 1; next <= Math.min(tick, drainTick + DRAIN_BINS); next++) drainBins[next % DRAIN_BINS] = 0;
    drainTick = tick;
    // The drain bins now hold the losses of the last 1.0 to 1.1 s (before this frame): the second's budget is what is left.
    let lastSecond = 0;
    for (let index = 0; index < DRAIN_BINS; index++) lastSecond += drainBins[index]!;
    // From the late surge on (no played run gets there) only the frame's budget holds, so that any squad ends by 6:00.
    secondBudget = time >= LATE_FROM ? MAX_UNITS : Math.max(SECOND_LOSS_MIN, Math.floor(SECOND_LOSS_SHARE * (units + lastSecond))) - lastSecond;

    // 1. Which lane the squad is in, from its centre, with a little hysteresis at the boundaries.
    const raw = laneOf(squadX);
    if (raw !== lane && (squadX < edges[lane]! - hyst || squadX > edges[lane + 1]! + hyst)) {
      lane = raw;
      laneTime = 0;
    }
    laneTime += dt;

    // 2. The stretch clock, which never depends on the player, and the seam rolling down the road.
    stretchLeft -= dt;
    if (stretchLeft <= 0) {
      const late = -stretchLeft;
      newStretch(late, dt);
      seamY = ground * late;
    } else if (seamY >= 0) seamY += ground * dt;
    if (seamY >= field) {
      seamY = -1;
      for (let index = 0; index < 3; index++) rolesAtLine[index] = roles[index]!;
    }

    // 3. Spawns on the fixed clock: the swarm's inflow, pads, the vault lane's slots, the stretch's Colossus.
    const fedLane = roles.indexOf("swarm");
    inflowDue += inflowAt(time) * dt;
    const arriving = Math.floor(inflowDue);
    inflowDue -= arriving;
    crowds[fedLane]!.count += arriving;
    padDue += ground * dt;
    while (padDue >= field * PAD_GAP) {
      padDue -= field * PAD_GAP;
      const pad = freePad();
      if (pad) {
        pad.live = true;
        pad.lane = roles.indexOf("recruit");
        // It passed y = 0 padDue ago; step 4 below moves it by this frame's ground step, so it ends the frame there.
        pad.y = padDue - ground * dt;
      }
    }
    itemIn -= dt;
    if (itemIn <= 0) {
      itemIn += ITEM_GAP;
      spawnItem();
      itemIndex += 1;
    }
    bossIn -= dt;
    // A late Colossus waits for the previous one to die; they never stack.
    if (bossIn <= 0 && bossOwed && !boss) {
      bossOwed = false;
      stats.bosses += 1;
      const hp = bossHpAt(stats.bosses, time);
      boss = { n: stats.bosses, lane: fedLane, x: mid(fedLane), y: 0, hp, maxHp: hp, locked: false, race: 0, flash: 0 };
      biteDue = 0;
      say("A Colossus is coming!");
      buzz("heavy");
    }

    // 4. Movement: crowds no longer fed walk in, pads, boxes and gates roll, the Colossus walks or races.
    for (let index = 0; index < 3; index++) {
      const crowd = crowds[index]!;
      if (index === fedLane) continue;
      if (crowd.count < 1) {
        crowd.count = 0;
        crowd.back = 0;
        crowd.wound = 0;
      } else crowd.back += (field / CROWD_WALK) * dt;
    }
    for (let at = 0; at < pads.length; at++) {
      const pad = pads[at]!;
      if (pad.live) pad.y += ground * dt;
    }
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live) continue;
      item.flash = Math.max(-1, item.flash - dt);
      item.y += itemSpeed() * dt;
    }
    if (boss) {
      boss.flash = Math.max(-1, boss.flash - dt);
      if (!boss.locked) {
        boss.y += (field / BOSS_WALK) * dt;
        if (boss.y >= field) {
          boss.y = field;
          boss.locked = true;
          buzz("heavy");
        }
      } else {
        boss.race += dt;
        boss.x += (squadX - boss.x) * Math.min(1, dt * 10);
      }
    }

    // 5. Fire, all of it into one target: a locked Colossus whatever the lane, else the nearest target in the
    // squad's lane once the squad has stood there FIRE_DELAY. Nothing there: the shots fly on and the damage is lost.
    // Only the part of the frame after the delay counts, so the delay is the same at every step size.
    const locked = boss !== null && boss.locked;
    const damage = dps() * (locked ? dt : Math.max(0, Math.min(dt, laneTime - FIRE_DELAY)));
    if (locked) {
      boss!.hp -= damage;
      flicker(boss!);
    } else if (damage > 0) {
      targetIn(lane);
      if (aimKind === AIM_CROWD) {
        const crowd = crowds[lane]!;
        crowd.wound += damage;
        const hp = enemyHp();
        const killed = Math.min(Math.floor(crowd.count), Math.floor(crowd.wound / hp));
        crowd.wound -= killed * hp;
        crowd.count -= killed;
        stats.kills += killed;
        score += killed * POINTS.enemy;
        for (let index = 0; index < Math.min(killed, look.SHARDS_PER_KILLS); index++) shard(mid(lane), frontOf(crowd), 0, 80);
        if (crowd.count < 1) crowd.wound = 0;
      } else if (aimKind === AIM_BOX) {
        aimItem!.hp -= damage;
        flicker(aimItem!);
      } else if (aimKind === AIM_COLOSSUS) {
        boss!.hp -= damage;
        flicker(boss!);
      }
    }

    // 6. Broken boxes pay out; a beaten Colossus is removed (a small reward, no shove, no pause).
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live || item.kind === "gate" || item.hp > 0) continue;
      item.live = false;
      grant(item);
    }
    if (boss && boss.hp <= 0) {
      stats.bossKills += 1;
      score += POINTS.boss;
      for (let index = 0; index < look.SHARDS_PER_COLOSSUS; index++) shard(boss.x, boss.y, 0, 160);
      boss = null;
      say("Colossus down!");
      buzz("heavy");
    }

    // 7. A locked Colossus bites; whole soldiers come from an accumulator, and a bite over the budget stays owed.
    if (boss && boss.locked) {
      biteDue += bite() * dt;
      const bites = Math.floor(biteDue);
      if (bites > 0) {
        const bitten = lose(bites);
        biteDue -= bitten;
        stats.bossLoss += bitten;
        if (dead()) return;
      }
    }

    // 8. Crowds spill over the line, from any lane: one soldier per enemy past it. Enemies over the frame's
    // budget stay at the line and spill next frame. A crowd within one enemy of the line stands at it, and in the
    // first stretch that tramples every other pad (OPENING_TRAMPLE).
    const gap = spacing();
    trampling = false;
    for (let at = 0; at < crowds.length; at++) {
      const crowd = crowds[at]!;
      if (crowd.count < 1) continue;
      const room = Math.max(0, (field - crowd.back) / gap);
      if (OPENING_TRAMPLE && stretch === 0 && crowd.count > room - 1) trampling = true;
      if (crowd.count > room) {
        const over = lose(Math.ceil(crowd.count - room));
        crowd.count -= over;
        stats.breachLoss += over;
        if (dead()) return;
      }
    }

    // 9. Arrivals at the line: pads and gates count after the dwell; unbroken boxes ram a squad in their lane. The
    // dwell is measured to the moment the pad or gate crossed the line within this frame, not to the frame's end,
    // so it is the same at every step size.
    for (let at = 0; at < pads.length; at++) {
      const pad = pads[at]!;
      if (!pad.live || pad.y < field) continue;
      pad.live = false;
      if (pad.lane !== lane || laneTime - (pad.y - field) / ground < DWELL) continue;
      if (trampling) {
        // Every other pad is trampled while a crowd stands at the line in the first stretch.
        trampleNext = !trampleNext;
        if (!trampledOnce) {
          trampledOnce = true;
          say("Crowd at your line: fewer recruits!");
        }
        if (!trampleNext) {
          stats.trampled += 1;
          continue;
        }
      }
      stats.padGain += gain(1);
    }
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live || item.y < field) continue;
      item.live = false;
      if (item.lane !== lane) continue;
      if (item.kind === "gate") {
        if (laneTime - (item.y - field) / itemSpeed() >= DWELL) {
          stats.rallyGain += gain(item.value);
          buzz("light");
        }
      } else {
        // The ram is the frame's last loss; the part of it over what is left of the budget is forgiven.
        stats.ramLoss += lose(ramOf(item.kind, units));
        if (dead()) return;
      }
    }
    noteHit();

    // 10. The squad stays on the road as it grows.
    const reach = reachOf(units);
    squadX = Math.max(reach, Math.min(width - reach, squadX));

    // 11. Cosmetics: tracers, shards, floaters. They never change a rule.
    if (boss && boss.locked) aimKind = AIM_NONE;
    else targetIn(lane);
    const stop = boss && boss.locked ? field * look.TRACER_STOP_RACE : aimKind > AIM_NONE ? Math.min(aimY, field * look.TRACER_STOP_NEAR) - field * look.TRACER_STOP_SHORT : far;
    // More soldiers (and faster fire) fire more shots, each from one soldier's place in the squad, up to
    // TRACER_RATE_MAX a second in all, so a big, fast-firing squad does not cost more to draw; beyond that the squad
    // shows its size in longer bursts (look.burstRounds), which cost no more lines.
    tracerDue += Math.min(look.TRACER_RATE_MAX, (look.TRACER_RATE_BASE + units * look.TRACER_RATE_PER_SOLDIER) * rateMult) * dt;
    const shown = Math.min(units, look.SHOWN_SOLDIERS);
    const spread = (reach - 4) / Math.sqrt(Math.max(1, shown));
    while (tracerDue >= 1) {
      tracerDue -= 1;
      let free: Tracer | null = null;
      for (let at = 0; at < tracers.length; at++) {
        const tracer = tracers[at]!;
        if (!tracer.live) {
          free = tracer;
          break;
        }
      }
      if (!free) {
        dropped += 1;
        tracerDue = 0;
        break;
      }
      cosmetic += 1;
      const post = Math.floor(look.scatter(cosmetic) * shown);
      free.live = true;
      free.x = squadX + Math.cos(post * 2.4) * spread * Math.sqrt(post);
      free.y = squadY - 8 + Math.sin(post * 2.4) * spread * Math.sqrt(post) * 0.6;
      free.stop = stop;
    }
    // A burst's rounds vanish one by one at its stop; it is gone when its tail gets there.
    const burst = burstLength();
    for (let at = 0; at < tracers.length; at++) {
      const tracer = tracers[at]!;
      if (!tracer.live) continue;
      tracer.y -= look.TRACER_SPEED * dt;
      if (tracer.y + burst <= tracer.stop) tracer.live = false;
    }
    for (let at = 0; at < shards.length; at++) {
      const piece = shards[at]!;
      if (piece.life <= 0) continue;
      piece.life -= dt;
      piece.x += piece.vx * dt;
      piece.y += piece.vy * dt;
    }
    for (let at = 0; at < floaters.length; at++) {
      const floater = floaters[at]!;
      floater.life -= dt;
    }

    // 12. The score, at most once a frame and only when it changed.
    if (score !== shownScore) {
      shownScore = score;
      env.setScore(score);
    }
  }

  // ---- Drawing.

  /** A burst's dash pattern in screen px, refilled each frame (setLineDash copies it), and the scale it is drawn at: three quarters of the way down the road. */
  const burstDash = [0, 0];
  const dashScale = view.scale(field * 0.75);
  /** Where padLabel() puts a pad's "+1": its centre on screen and its font size in px. */
  let padLabelX = 0;
  let padLabelY = 0;
  let padLabelPx = 0;
  function padLabel(pad: Pad, padDepth: number): void {
    const s = view.scale(pad.y);
    padLabelX = view.x(mid(pad.lane), pad.y - padDepth / 2);
    padLabelY = view.y(pad.y - padDepth / 2) - 4 * s;
    padLabelPx = Math.min(look.FONT_MAX, Math.max(look.FONT_MIN, Math.round(16 * s)));
  }
  /** Where gateLabel() puts a released gate's "+N": at drawGate's banner centre for a gate GATE_TALL tall, and its font size. */
  let gateLabelX = 0;
  let gateLabelY = 0;
  let gateLabelPx = 0;
  function gateLabel(item: Item): void {
    const s = view.scale(item.y);
    const tall = look.GATE_TALL * s;
    gateLabelX = view.x(mid(item.lane), item.y);
    gateLabelY = view.y(item.y) - tall + (tall * 0.58) / 2 + 1;
    gateLabelPx = Math.min(look.FONT_MAX, Math.max(look.FONT_MIN, Math.round(20 * s)));
  }

  const labelKey = new Float64Array(LABELS).fill(NaN);
  const labelText: string[] = new Array<string>(LABELS).fill("");
  /** The text for a label slot showing `value`; a new string only when the value changed. */
  function label(slot: number, value: number): string {
    if (labelKey[slot] === value) return labelText[slot]!;
    labelKey[slot] = value;
    const text =
      slot >= LABEL_FLOAT ? (value > 0 ? `+${value}` : `−${-value}`)
      : slot === LABEL_DRAIN ? `−${value}/s`
      : slot === LABEL_COUNT ? (value >= MAX_UNITS ? `${value} MAX` : String(value))
      : slot >= LABEL_GATE && slot < LABEL_CROWD ? `+${value}`
      : String(value);
    labelText[slot] = text;
    return text;
  }

  let fontPx = 0;
  let fontWeight = 0;
  /** Sets the font only when size or weight changes; sizes are rounded and kept within 12..48 px. */
  function font(ctx: CanvasRenderingContext2D, px: number, weight: number): void {
    const size = Math.min(look.FONT_MAX, Math.max(look.FONT_MIN, Math.round(px)));
    if (size === fontPx && weight === fontWeight) return;
    fontPx = size;
    fontWeight = weight;
    ctx.font = look.FONTS[weight]![size]!;
  }

  function render(ctx: CanvasRenderingContext2D): void {
    fontPx = 0;
    fontWeight = 0;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // The road, every pixel filled once with an opaque flat colour: the backdrop, the ground below the lane floors,
    // then the three floors edge to edge. Behind a travelling seam a lane shows its new role; in front, its old one.
    const near = field + 30;
    const bottom = squadY * 1.6;
    ctx.fillStyle = look.BACKDROP;
    ctx.fillRect(0, 0, width, height);
    drawStrip(ctx, view, 0, width, near - 2, bottom, look.GROUND_NEAR);
    for (let index = 0; index < 3; index++) {
      const lit = index === lane ? 1 : 0;
      const x0 = edges[index]!;
      const x1 = edges[index + 1]!;
      if (seamY >= 0) {
        drawStrip(ctx, view, x0, x1, far, seamY, look.FLOOR[roles[index]!][lit]);
        drawStrip(ctx, view, x0, x1, seamY, near, look.FLOOR[rolesAtLine[index]!][lit]);
      } else drawStrip(ctx, view, x0, x1, far, near, look.FLOOR[roles[index]!][lit]);
    }
    // Cross lines scrolling with the ground, and the road's edges, over the floors.
    ctx.strokeStyle = look.CROSS_LINE;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = far - (far % GROUND_STEP) + (scroll % GROUND_STEP); y < bottom; y += GROUND_STEP) {
      ctx.moveTo(view.x(0, y), view.y(y));
      ctx.lineTo(view.x(width, y), view.y(y));
    }
    ctx.stroke();
    ctx.strokeStyle = look.ROAD_EDGE;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(view.x(0, far), view.y(far));
    ctx.lineTo(view.x(0, bottom), view.y(bottom));
    ctx.moveTo(view.x(width, far), view.y(far));
    ctx.lineTo(view.x(width, bottom), view.y(bottom));
    ctx.stroke();
    ctx.strokeStyle = look.DIVIDER;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let index = 1; index <= 2; index++) {
      ctx.moveTo(view.x(edges[index]!, far), view.y(far));
      ctx.lineTo(view.x(edges[index]!, near), view.y(near));
    }
    ctx.stroke();
    // The seam: where the new deal begins.
    if (seamY >= 0) {
      ctx.strokeStyle = look.SEAM;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(view.x(0, seamY), view.y(seamY));
      ctx.lineTo(view.x(width, seamY), view.y(seamY));
      ctx.stroke();
    }
    // The line: red while any crowd is close to it.
    let danger = 0;
    for (let at = 0; at < crowds.length; at++) {
      const crowd = crowds[at]!;
      if (crowd.count >= 1) danger = Math.max(danger, frontOf(crowd) / field);
    }
    const red = danger > look.LINE_RED;
    ctx.strokeStyle = red ? look.PINK : look.LINE_CALM;
    ctx.lineWidth = red ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(view.x(0, field), view.y(field));
    ctx.lineTo(view.x(width, field), view.y(field));
    ctx.stroke();

    // Crowd bodies lie under everything that stands on the road.
    for (let index = 0; index < 3; index++) drawCrowdBody(ctx, index);

    // Pads: all tops in one fill, all front edges in another.
    const padDepth = field * PAD_GAP * look.PAD_DEEP;
    const padW = laneW * look.PAD_WIDE;
    const padInset = laneW * look.PAD_INSET;
    ctx.fillStyle = trampling ? look.PAD_TOP_TRAMPLED : look.PAD_TOP;
    ctx.beginPath();
    labelBoxCount = 0;
    for (let at = 0; at < pads.length; at++) {
      const pad = pads[at]!;
      if (!pad.live) continue;
      tracePlate(ctx, view, pad.lane * laneW + padInset, pad.y - padDepth, padW, padDepth, look.PAD_RAISE);
      // Its "+1" is drawn later, over the squad; note where, for the Colossus's bar.
      if (pad.y < padDepth) continue;
      padLabel(pad, padDepth);
      noteLabel(padLabelX, padLabelX, padLabelY - padLabelPx * 0.45, padLabelY + padLabelPx * 0.45, padLabelPx * 0.6);
    }
    padLabelCount = labelBoxCount;
    ctx.fill();
    ctx.fillStyle = trampling ? look.PAD_EDGE_TRAMPLED : look.PAD_EDGE;
    ctx.beginPath();
    for (let at = 0; at < pads.length; at++) {
      const pad = pads[at]!;
      if (pad.live) tracePlate(ctx, view, pad.lane * laneW + padInset, pad.y - look.PAD_RAISE, padW, look.PAD_RAISE, look.PAD_RAISE);
    }
    ctx.fill();

    // Boxes, then gates (within a lane they never overlap in depth).
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (item.live && item.kind !== "gate") drawBoxItem(ctx, item);
    }
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live || item.kind !== "gate") continue;
      const w = laneW * look.GATE_WIDE;
      drawGate(ctx, view, mid(item.lane) - w / 2, item.y, w, look.GATE_TALL, look.GATE_FILL, look.GREEN);
      // Its number is drawn later, over the squad (gateLabel below); note where, for the Colossus's bar.
      if (item.y < 0) continue;
      gateLabel(item);
      noteLabel(gateLabelX, gateLabelX, gateLabelY - gateLabelPx * 0.45, gateLabelY + gateLabelPx * 0.45, label(LABEL_GATE + item.slot, item.value).length * gateLabelPx * 0.31);
    }

    // Crowd figures: all back rows in one fill, all front rows in another.
    for (let tone = 0; tone < 2; tone++) {
      ctx.fillStyle = tone === 0 ? look.CROWD_BACK : look.CROWD_FRONT;
      ctx.beginPath();
      for (let index = 0; index < 3; index++) traceCrowd(ctx, index, tone);
      ctx.fill();
    }

    // The Colossus under the shots and the squad; its bar too while it walks, over the squad's layer while it races.
    if (boss) {
      drawColossusBody(ctx);
      if (!boss.locked) drawColossusBar(ctx);
    }

    // Tracers in the current weapon's look: halo pass (levels 3-5), then core pass, one path each. Each is drawn from
    // its tail to its head (cut at its stop), so a burst's dash pattern travels with it and its rounds vanish one by
    // one at the stop. They are drawn only above the squad's middle row (where its middle soldier fires from), so a
    // burst comes out of the squad and never trails behind it; and the "+1" of every pad in a lane with shots in it is
    // cut out of that area, so the shots pass under the pad labels and never cover them.
    const shot = look.SHOT_LOOK[level - 1]!;
    const extra = look.HEAVIER_WIDTH * Math.min(look.HEAVIER_SHOWN, powerTaken);
    const burst = burstLength();
    let shotLanes = 0;
    for (let at = 0; at < tracers.length; at++) {
      const tracer = tracers[at]!;
      if (tracer.live) shotLanes |= 1 << laneOf(tracer.x);
    }
    if (shotLanes > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, width, view.y(squadY) - 8);
      for (let at = 0; at < pads.length; at++) {
        const pad = pads[at]!;
        if (!pad.live || pad.y < padDepth || !(shotLanes & (1 << pad.lane))) continue;
        padLabel(pad, padDepth);
        const halfW = padLabelPx * 0.6 + look.PAD_LABEL_CLEAR;
        const halfH = padLabelPx * 0.45 + look.PAD_LABEL_CLEAR;
        ctx.rect(padLabelX - halfW, padLabelY - halfH, 2 * halfW, 2 * halfH);
      }
      ctx.clip("evenodd");
      burstDash[0] = shot.length * look.BURST_ROUND * dashScale;
      burstDash[1] = shot.length * (look.BURST_SPACING - look.BURST_ROUND) * dashScale;
      ctx.setLineDash(burstDash);
      for (let pass = shot.haloWidth > 0 ? 0 : 1; pass < 2; pass++) {
        ctx.strokeStyle = pass === 0 ? shot.halo : shot.core;
        ctx.lineWidth = pass === 0 ? shot.haloWidth + extra : shot.width + extra;
        ctx.beginPath();
        for (let at = 0; at < tracers.length; at++) {
          const tracer = tracers[at]!;
          if (!tracer.live) continue;
          const tail = tracer.y + burst;
          const head = Math.max(tracer.y, tracer.stop);
          ctx.moveTo(view.x(tracer.x, tail), view.y(tail) - 8 * view.scale(tail));
          ctx.lineTo(view.x(tracer.x, head), view.y(head) - 8 * view.scale(head));
        }
        ctx.stroke();
      }
      // Restoring drops the clip and the dash pattern together.
      ctx.restore();
    }

    // Shards, one fill per tone.
    for (let tone = 0; tone < 3; tone++) {
      let any = false;
      for (let at = 0; at < shards.length; at++) {
        const piece = shards[at]!;
        if (piece.life <= 0 || piece.tone !== tone) continue;
        if (!any) {
          ctx.fillStyle = look.SHARD_COLOURS[tone]!;
          ctx.beginPath();
          any = true;
        }
        const s = view.scale(piece.y);
        ctx.rect(view.x(piece.x, piece.y) - 2, view.y(piece.y) - 10 * s, 4, 4);
      }
      if (any) ctx.fill();
    }

    // The squad: one shadow, then every drawn soldier on a spiral in one fill.
    const reach = reachOf(units);
    ctx.fillStyle = look.SQUAD_SHADOW;
    ctx.beginPath();
    ctx.ellipse(view.x(squadX, squadY), view.y(squadY) + 2, reach * look.SHADOW_WIDE, reach * look.SHADOW_TALL, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = hurt > 0 ? "#ffffff" : look.BLUE;
    ctx.beginPath();
    const shown = Math.min(units, look.SHOWN_SOLDIERS);
    const spread = (reach - 4) / Math.sqrt(Math.max(1, shown));
    for (let index = shown - 1; index >= 0; index--) {
      const radius = spread * Math.sqrt(index);
      traceBall(ctx, view, squadX + Math.cos(index * 2.4) * radius, squadY + Math.sin(index * 2.4) * radius * 0.6, look.SOLDIER_R);
    }
    ctx.fill();

    if (boss && boss.locked) drawColossusBar(ctx);

    // Numbers on things the squad collects go over the squad, so it never hides them.
    ctx.fillStyle = look.TEXT;
    for (let at = 0; at < pads.length; at++) {
      const pad = pads[at]!;
      if (!pad.live || pad.y < padDepth) continue;
      padLabel(pad, padDepth);
      font(ctx, padLabelPx, 800);
      ctx.fillText("+1", padLabelX, padLabelY);
    }
    for (let at = 0; at < items.length; at++) {
      const item = items[at]!;
      if (!item.live || item.y < 0 || item.kind !== "gate") continue;
      gateLabel(item);
      font(ctx, gateLabelPx, 800);
      ctx.fillText(label(LABEL_GATE + item.slot, item.value), gateLabelX, gateLabelY);
    }

    // Crowd counts at their fronts.
    for (let index = 0; index < 3; index++) {
      const crowd = crowds[index]!;
      if (crowd.count < 1) continue;
      const front = frontOf(crowd);
      const sx = view.x(mid(index), front);
      let sy = Math.min(view.y(front) + 14, view.y(field) - 12);
      // A crowd at the line in front of the squad: its count goes just above the squad's discs, never on them.
      const squadTop = view.y(squadY - reach * 0.6) - 2 * look.SOLDIER_R * view.scale(squadY) - 2;
      if (Math.abs(sx - view.x(squadX, squadY)) < reach + look.SMALL_PILL_WIDE / 2 && sy + look.SMALL_PILL_TALL / 2 > squadTop) sy = squadTop - look.SMALL_PILL_TALL / 2;
      // Never over the Colossus's bar, health number or diamond, so its number is the only one on it: a pill that
      // would overlap the bar's width and sit on the bar or the diamond goes above the bar (for a locked Colossus
      // also whenever it would sit lower, so it never covers the diamond on the squad). A pill that would go above
      // PILL_TOP_MIN (under the HUD) sits just below the bar instead.
      const pillH = look.SMALL_PILL_TALL;
      if (boss && Math.abs(sx - barX) < (look.BAR_WIDE + look.BAR_NUMBER_WIDE) / 2 + 2 + look.SMALL_PILL_WIDE / 2 && (boss.locked ? sy > barTop - pillH / 2 - 2 : sy + pillH / 2 > barTop && sy - pillH / 2 < diamondBottom)) {
        sy = barTop - pillH / 2 - 2;
        if (sy - pillH / 2 < look.PILL_TOP_MIN) sy = barTop + 18 + 2 + pillH / 2;
      }
      drawPill(ctx, sx, sy, look.SMALL_PILL_WIDE, pillH, front / field > look.LINE_RED ? look.PINK : look.PANEL);
      ctx.fillStyle = look.TEXT;
      font(ctx, 15, 800);
      ctx.fillText(label(LABEL_CROWD + index, Math.floor(crowd.count)), sx, sy + 1);
    }

    // The head count, and the red drain readout whenever soldiers were lost in the last second.
    const countText = label(LABEL_COUNT, units);
    const countW = look.HEAD_PILL_WIDE + Math.max(0, countText.length - 4) * look.HEAD_PILL_PER_CHAR;
    const countY = view.y(squadY) + reach * 0.6 + look.HEAD_PILL_BELOW;
    const countX = Math.max(countW / 2 + 12, Math.min(width - countW / 2 - 12, view.x(squadX, squadY)));
    drawPill(ctx, countX, countY, countW, look.HEAD_PILL_TALL, look.PANEL);
    ctx.fillStyle = hurt > 0 ? look.PINK : look.TEXT;
    font(ctx, 20, 800);
    ctx.fillText(countText, countX, countY + 1);
    const drain = drainShown();
    if (drain > 0) {
      ctx.fillStyle = look.PINK;
      font(ctx, 14, 800);
      ctx.fillText(label(LABEL_DRAIN, Math.round(drain)), countX, countY + look.DRAIN_BELOW);
    }
    // Floaters sit 60 px from the count, on the side towards the middle of the screen; gains rise from above the
    // count and losses sink from below it, so the two never meet, and both stay clear of the drain readout.
    const side = countX > width / 2 ? -look.FLOAT_SIDE : look.FLOAT_SIDE;
    for (let at = 0; at < floaters.length; at++) {
      const floater = floaters[at]!;
      if (floater.life <= 0) continue;
      const age = look.FLOATER_LIFE - floater.life;
      const fy = floater.amount > 0 ? countY - look.FLOAT_UP - age * look.FLOAT_RISE : countY + look.FLOAT_DOWN + age * look.FLOAT_SINK;
      ctx.globalAlpha = Math.min(1, floater.life / look.FLOATER_FADE);
      drawPill(ctx, countX + side, fy, look.SMALL_PILL_WIDE, look.SMALL_PILL_TALL, look.FLOATER_PANEL);
      ctx.fillStyle = floater.amount > 0 ? look.GREEN : look.PINK;
      font(ctx, 16, 800);
      ctx.fillText(label(LABEL_FLOAT + floater.slot, floater.amount), countX + side, fy + 1);
    }
    ctx.globalAlpha = 1;

    // Event lines below the line and above the hint: never on the Colossus bar, the HUD or the lane tops. On a
    // short screen with a big squad the head count and its drain readout reach down to where they stand, so there
    // they move down below the readout (they still fit: the drain is at most about height - 43 at 320x480).
    const lowest = countY + (drain > 0 ? look.DRAIN_BELOW + look.TEXT_CLEAR : look.HEAD_PILL_TALL / 2);
    const toastY = Math.min(height - look.TOAST_LOWEST, Math.max(height - look.TOAST_ABOVE, lowest + look.TEXT_CLEAR));
    if (toastFor > 0) {
      ctx.globalAlpha = Math.min(1, toastFor);
      ctx.fillStyle = look.GOLD;
      font(ctx, 16, 700);
      ctx.fillText(toast, width / 2, toastY);
      ctx.globalAlpha = 1;
    }
    // The hint lines of the opening, one at a time; the first is fully visible on the first frame.
    const hint = Math.floor(time / look.HINT_SECONDS);
    if (hint < look.HINTS.length) {
      const into = time - hint * look.HINT_SECONDS;
      ctx.globalAlpha = 0.85 * Math.min(1, hint === 0 ? 1 : into * 3, (look.HINT_SECONDS - into) * 3);
      ctx.fillStyle = look.TEXT;
      font(ctx, 14, 600);
      // The pads hint (and the boxes hint after it) would not say what is going on while the crowd stands at the
      // line and tramples the pads, so from the pads hint on, while the pads are dim, it says what to do instead.
      const hintY = Math.min(height - look.HINT_LOWEST, Math.max(height - look.HINT_ABOVE, (toastFor > 0 ? toastY : lowest) + look.HINT_CLEAR));
      ctx.fillText(hint >= 2 && trampling ? look.TRAMPLE_HINT : look.HINTS[hint]!, width / 2, hintY);
      ctx.globalAlpha = 1;
    }
    ctx.textBaseline = "alphabetic";
  }

  /** A crate or vault: (a vault's towed gate first,) the box, its reward on a dark chip, and its price under that. */
  function drawBoxItem(ctx: CanvasRenderingContext2D, item: Item): void {
    const centre = mid(item.lane);
    const vault = item.kind === "vault";
    if (vault) {
      // The gate it tows, waiting behind it, with its value (doubled when the vault gives the doubled rally).
      const w = laneW * look.GATE_WIDE;
      const gy = item.y - field * GATE_BEHIND;
      const [gx, gyScreen, gs] = drawGate(ctx, view, centre - w / 2, gy, w, look.TOWED_GATE_TALL, look.TOWED_GATE_FILL, look.TOWED_GATE_STROKE);
      ctx.fillStyle = look.TEXT;
      font(ctx, 20 * gs, 800);
      const gateText = label(LABEL_GATE + item.slot, item.reward === "rally" ? item.value * 2 : item.value);
      ctx.fillText(gateText, gx, gyScreen + 1);
      noteLabel(gx, gx, gyScreen + 1 - fontPx * 0.45, gyScreen + 1 + fontPx * 0.45, gateText.length * fontPx * 0.31);
    }
    const w = laneW * (vault ? look.VAULT_WIDE : look.CRATE_WIDE);
    const d = field * (vault ? look.VAULT_DEPTH : look.CRATE_DEPTH);
    const faces = item.flash > 0 ? look.LIT_FACES : vault ? look.VAULT_FACES : look.CRATE_FACES;
    const [cx, cy, s] = drawBox(ctx, view, centre - w / 2, item.y - d, w, d, vault ? look.VAULT_TALL : look.CRATE_TALL, faces[0], faces[1]);
    // The reward on a dark chip, at full strength from the moment the box appears, and the price under it. Both
    // keep a floor size so far boxes stay readable; the pair is centred on the box's front face.
    const chipH = Math.max(20, 22 * s);
    const priceH = Math.max(12, (vault ? 17 : 15) * s);
    const chipY = cy - (priceH + 2) / 2;
    const priceY = chipY + chipH / 2 + 2 + priceH / 2;
    const glyph = chipH - 6; // at least 14 px tall
    if (vault) {
      const chipW = chipH * 3.4;
      drawPill(ctx, cx, chipY, chipW, chipH, look.CHIP);
      // The next level's shot as it will look (halo, then core at twice its width), or a gold stroke for the
      // doubled rally; then "LV2".."LV5" or "x2".
      const next = look.SHOT_LOOK[Math.min(4, level)]!;
      const k = chipH / 22;
      const sx = cx - chipW * 0.22;
      const rally = item.reward === "rally";
      for (let pass = next.haloWidth > 0 && !rally ? 0 : 1; pass < 2; pass++) {
        ctx.strokeStyle = pass === 0 ? next.halo : rally ? look.GOLD : next.core;
        ctx.lineWidth = (pass === 0 ? next.haloWidth : next.width * 2) * k;
        ctx.beginPath();
        ctx.moveTo(sx - glyph * 0.5, chipY + glyph * 0.3);
        ctx.lineTo(sx + glyph * 0.5, chipY - glyph * 0.3);
        ctx.stroke();
      }
      ctx.fillStyle = look.TEXT;
      font(ctx, 14 * k, 800);
      ctx.fillText(rally ? look.RALLY_TEXT : look.LEVEL_TEXT[Math.min(5, level + 1)]!, cx + chipW * 0.2, chipY + 1);
    } else {
      drawPill(ctx, cx, chipY, chipH * 2.1, chipH, look.CHIP);
      ctx.fillStyle = look.glyphColour(item.reward);
      ctx.beginPath();
      look.traceGlyph(ctx, item.reward, cx, chipY, glyph);
      ctx.fill();
    }
    ctx.fillStyle = look.GOLD;
    font(ctx, priceH, 800);
    const priceText = label(LABEL_PRICE + item.slot, Math.ceil(Math.max(0, item.hp)));
    ctx.fillText(priceText, cx, priceY + 1);
    // The reward chip and the price together, for the Colossus's bar to keep off.
    noteLabel(cx, cx, chipY - chipH / 2, priceY + 1 + fontPx * 0.45, Math.max((vault ? chipH * 3.4 : chipH * 2.1) / 2, priceText.length * fontPx * 0.31));
  }

  /** Screen boxes of this frame's pad, box and gate labels (x0, y0, x1, y1 each), noted as they are drawn: the pads' first. */
  const labelBoxes = new Float64Array((PADS + ITEMS * 2) * 4);
  let labelBoxCount = 0;
  let padLabelCount = 0;
  /** Notes a label spanning x0..x1 (plus halfW each side) and y0..y1 on screen. */
  function noteLabel(x0: number, x1: number, y0: number, y1: number, halfW: number): void {
    if (labelBoxCount >= PADS + ITEMS * 2) return;
    const at = labelBoxCount++ * 4;
    labelBoxes[at] = x0 - halfW;
    labelBoxes[at + 1] = y0;
    labelBoxes[at + 2] = x1 + halfW;
    labelBoxes[at + 3] = y1;
  }
  /**
   * Whether the Colossus's bar, its backing from (left - 2, top) BAR_WIDE + BAR_NUMBER_WIDE + 4 wide and 18 tall, comes
   * within BAR_CLEAR of a noted label, from the `first` on (padLabelCount: boxes and gates only).
   */
  function barCovers(left: number, top: number, first: number): boolean {
    const right = left + look.BAR_WIDE + look.BAR_NUMBER_WIDE + 2;
    for (let at = first * 4; at < labelBoxCount * 4; at += 4) {
      if (left - 2 < labelBoxes[at + 2]! + look.BAR_CLEAR && right > labelBoxes[at]! - look.BAR_CLEAR && top < labelBoxes[at + 3]! + look.BAR_CLEAR && top + 18 > labelBoxes[at + 1]! - look.BAR_CLEAR) return true;
    }
    return false;
  }

  /** The crowd's body from its back to behind its figure rows: one opaque fill, plus one stroke of marching row lines. */
  function drawCrowdBody(ctx: CanvasRenderingContext2D, index: number): void {
    const crowd = crowds[index]!;
    if (crowd.count < 1) return;
    const front = frontOf(crowd);
    const back = roles[index] === "swarm" ? far : crowd.back;
    const left = edges[index]! + 6;
    const right = edges[index + 1]! - 6;
    const rowGap = field * look.CROWD_ROW_GAP;
    const rows = Math.min(look.CROWD_ROWS, Math.ceil(crowd.count / look.CROWD_COLS));
    const bodyEnd = front - rowGap * rows;
    if (bodyEnd <= back) return;
    // In the colour the body has over this lane's floor; split at a travelling seam like the floor.
    const lit = index === lane ? 1 : 0;
    if (seamY > back && seamY < bodyEnd) {
      drawStrip(ctx, view, left, right, back, seamY, look.BODY[roles[index]!][lit]);
      drawStrip(ctx, view, left, right, seamY, bodyEnd, look.BODY[rolesAtLine[index]!][lit]);
    } else drawStrip(ctx, view, left, right, back, bodyEnd, look.BODY[(seamY >= 0 && back >= seamY ? rolesAtLine : roles)[index]!][lit]);
    ctx.strokeStyle = look.CROWD_ROWS_LINE;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const march = ((scroll / GROUND_STEP) * rowGap * 2) % (rowGap * 2);
    for (let y = bodyEnd - march; y > back; y -= rowGap * 2) {
      ctx.moveTo(view.x(left, y), view.y(y));
      ctx.lineTo(view.x(right, y), view.y(y));
    }
    ctx.stroke();
  }

  /** Adds a crowd's figure rows to the current path: the two front rows for tone 1, the rows behind them for tone 0. */
  function traceCrowd(ctx: CanvasRenderingContext2D, index: number, tone: number): void {
    const crowd = crowds[index]!;
    if (crowd.count < 1) return;
    const front = frontOf(crowd);
    const back = roles[index] === "swarm" ? far : crowd.back;
    const left = edges[index]! + 6;
    const right = edges[index + 1]! - 6;
    const rowGap = field * look.CROWD_ROW_GAP;
    const rows = Math.min(look.CROWD_ROWS, Math.ceil(crowd.count / look.CROWD_COLS));
    const march = ((scroll / GROUND_STEP) * rowGap) % rowGap;
    let remaining = Math.floor(crowd.count);
    for (let row = 0; row < rows; row++) {
      const inRow = Math.min(look.CROWD_COLS, remaining);
      remaining -= inRow;
      if ((row < 2) !== (tone === 1)) continue;
      const y = front - row * rowGap - march;
      if (y < back) continue;
      for (let col = 0; col < inRow; col++) {
        const jitter = (look.scatter(row * 31 + col + index * 7) - 0.5) * 8;
        traceDiamond(ctx, view, left + ((col + 0.5 + (look.CROWD_COLS - inRow) / 2) / look.CROWD_COLS) * (right - left) + jitter, y, look.FIGURE_R, 2.5);
      }
    }
  }

  /** Where the Colossus's bar was drawn this frame (its centre x and its backing's top), so crowd pills can avoid it. */
  let barX = 0;
  let barTop = 0;
  /** ...and the screen y of its diamond's lowest point. */
  let diamondBottom = 0;
  let bossCx = 0;
  let bossCy = 0;
  let bossS = 1;
  /** The Colossus's diamond, drawn beneath the squad (and its tracers), so a race never hides the squad's discs. */
  function drawColossusBody(ctx: CanvasRenderingContext2D): void {
    if (!boss) return;
    const [cx, cy, s] = drawDiamond(ctx, view, boss.x, boss.y, look.COLOSSUS_R, boss.flash > 0 ? look.FLASH : look.COLOSSUS);
    bossCx = cx;
    bossCy = cy;
    bossS = s;
    diamondBottom = cy + look.COLOSSUS_R * s;
  }
  /**
   * The Colossus's health bar, then the number to its right on the same dark backing, so the number is never over the
   * pink fill. Centred over the diamond, but kept whole on screen with its backing (a four-digit number in the right
   * lane); while it walks it moves off any pad's, box's or gate's label it would cover (look.BAR_CLEAR); in a race it is drawn
   * over the squad's layer and lifted to just above the squad's top disc.
   */
  function drawColossusBar(ctx: CanvasRenderingContext2D): void {
    if (!boss) return;
    const w = look.BAR_WIDE;
    const all = w + look.BAR_NUMBER_WIDE;
    let left = Math.max(look.BAR_EDGE, Math.min(width - look.BAR_EDGE - all, bossCx - all / 2));
    let barY = bossCy - look.COLOSSUS_R * bossS * 1.2 - 16;
    if (boss.locked) barY = Math.min(barY, view.y(squadY - reachOf(units) * 0.6) - 2 * look.SOLDIER_R * view.scale(squadY) - 20);
    else if (barCovers(left, barY - 2, 0)) {
      // The nearest place just clear of one of the labels that covers no label: beside it (the bar still over the
      // diamond and on screen), or above or below it (never above HUD_BOTTOM nor below the diamond's lowest point).
      // If there is none, the nearest such place that covers no box's or gate's label (a pad's "+1" may then be
      // under it); if there is none either, it stays where it was.
      let bestLeft = left;
      let bestY = barY;
      let best = Infinity;
      for (let pass = 0; pass < 2 && best === Infinity; pass++) {
        const first = pass === 0 ? 0 : padLabelCount;
        if (pass === 1 && !barCovers(left, barY - 2, first)) break;
        for (let at = 0; at < labelBoxCount * 4; at += 4) {
          for (let side = 0; side < 2; side++) {
            const x = side === 0 ? labelBoxes[at]! - look.BAR_CLEAR - all - 2 : labelBoxes[at + 2]! + look.BAR_CLEAR + 2;
            const cost = Math.abs(x - left);
            if (cost < best && barY - 2 >= look.HUD_BOTTOM && x >= look.BAR_EDGE && x <= width - look.BAR_EDGE - all && bossCx >= x && bossCx <= x + all && !barCovers(x, barY - 2, first)) {
              best = cost;
              bestLeft = x;
              bestY = barY;
            }
            const y = side === 0 ? labelBoxes[at + 1]! - look.BAR_CLEAR - 16 : labelBoxes[at + 3]! + look.BAR_CLEAR + 2;
            const lift = (y < barY ? look.BAR_UP_COST : 1) * Math.abs(y - barY);
            if (lift < best && y - 2 >= look.HUD_BOTTOM && y + 16 <= diamondBottom && !barCovers(left, y - 2, first)) {
              best = lift;
              bestLeft = left;
              bestY = y;
            }
          }
        }
      }
      left = bestLeft;
      barY = bestY;
    }
    barX = left + all / 2;
    barTop = barY - 2;
    ctx.fillStyle = look.CHIP;
    ctx.fillRect(left - 2, barY - 2, all + 4, 18);
    ctx.fillStyle = look.PINK;
    ctx.fillRect(left, barY, w * Math.max(0, boss.hp / boss.maxHp), 14);
    ctx.fillStyle = look.TEXT;
    font(ctx, 13, 800);
    ctx.fillText(label(LABEL_BOSS, Math.ceil(Math.max(0, boss.hp))), left + w + look.BAR_NUMBER_WIDE / 2, barY + 7.5);
  }

  return {
    peek: () => {
      const drain = drainShown();
      return {
        time,
        units,
        score,
        squadX,
        squadY,
        width,
        field,
        ground,
        edges: [...edges] as [number, number, number, number],
        roles: [...roles] as [LaneRole, LaneRole, LaneRole],
        rolesAtLine: [...rolesAtLine] as [LaneRole, LaneRole, LaneRole],
        stretch,
        stretchLeft,
        seamY,
        lane,
        laneTime,
        dps: dps(),
        level,
        swarm: { hp: enemyHp(), inflow: inflowAt(time), cap: capacityAt(time), spacing: spacing(), demand: demandAt(time) },
        crowds: crowds.map((crowd, index) => ({ count: crowd.count, back: crowd.back, front: crowd.count >= 1 ? frontOf(crowd) : -1, fed: roles[index] === "swarm" })),
        boss: boss ? { lane: boss.lane, y: boss.y, hp: boss.hp, maxHp: boss.maxHp, bite: bite(), locked: boss.locked, n: boss.n } : null,
        items: items.filter((item) => item.live).map((item) => ({ kind: item.kind, lane: item.lane, y: item.y, hp: item.hp, value: item.value, reward: item.reward, speed: itemSpeed() })),
        pads: pads.filter((pad) => pad.live).map((pad) => ({ lane: pad.lane, y: pad.y })),
        drain,
        trampling,
        stats: { ...stats },
        pools: {
          pads: pads.filter((pad) => pad.live).length,
          items: items.filter((item) => item.live).length,
          tracers: tracers.filter((tracer) => tracer.live).length,
          shards: shards.filter((piece) => piece.life > 0).length,
          floaters: floaters.filter((floater) => floater.life > 0).length,
          overflow,
          dropped,
        },
        draws,
      };
    },
    pointerDown(x) {
      dragX = x;
    },
    pointerMove(x) {
      if (dragX === null) return;
      const reach = reachOf(units);
      squadX = Math.max(reach, Math.min(width - reach, squadX + (x - dragX)));
      dragX = x;
    },
    pointerUp() {
      dragX = null;
    },
    // The shell calls this when it takes the touch away (pause, game over): drop the grip without moving.
    pointerCancel() {
      dragX = null;
    },
    update,
    render,
  };
}

export const squadRush: GameDef = {
  id: "squad-rush",
  name: "Squad Rush",
  tagline: "Pick a lane: grow, upgrade, or hold the crowd back.",
  color: "#ffd166",
  create: createSquadRush,
  // The menu's fixed seed deals swarm / vault / recruit (left to right). The
  // squad breaks the first crate, grows on the pads, thins the crowd, breaks
  // the first vault (its green gate rolls in with its number), grows on the
  // pads again, shoots into the crowd, and is shooting at the next crate when
  // the picture is taken: all three lanes in use. It is taken at 24.0 s, just
  // as one hint line has faded out and before the next fades in, more than
  // 1.6 s after the last event line and 0.9 s after the last +N pill, so no
  // text but the head count lies under the tile's name (tests/squad-rush.ts
  // checks it).
  preview(player) {
    player.down(180, 500);
    player.wait(2.5);
    player.move(300, 500);
    player.wait(4);
    player.move(60, 500);
    player.wait(2.5);
    player.move(180, 500);
    player.wait(6.95);
    player.move(300, 500);
    player.wait(6.95);
    player.move(60, 500);
    player.wait(0.45);
    player.move(180, 500);
    player.wait(0.55);
  },
};
