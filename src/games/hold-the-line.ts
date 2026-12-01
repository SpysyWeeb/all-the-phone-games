import type { Choice, GameDef, GameEnv, GameInstance } from "../shell/types.ts";
import { drawBox, drawGate, drawGround, drawLabel, makeView } from "./perspective.ts";

// Hold the Line: soldiers are deployed from the line at the bottom and march
// straight up the field. A soldier that walks through a multiplier gate
// becomes several. Soldiers and enemy soldiers cancel out when they meet, and
// soldiers that reach an enemy base wear it down. Enemies that reach the line
// damage it, and the line then throws the others near it back up the field.
// Breaking a base while another stands routs the enemies it sent that are
// still in its half of the field. Destroying every base clears the wave; the
// soldiers on the field march on into the next one.
//
// Soldiers never steer: where the stream goes is entirely the player's aim.

interface Friend {
  x: number;
  y: number;
  /** Bit set of this wave's gates this soldier (or the one it was copied from) has used. */
  used: number;
}

interface Enemy {
  /** From the same counter as base ids, so a test can follow one across frames. */
  id: number;
  x: number;
  y: number;
  /** Collision radius; drawing uses enemySize(). */
  r: number;
  hp: number;
  speed: number;
  /** Damage to the line if it gets there. */
  bite: number;
  brute: boolean;
  /** The base that sent it: a rout removes only its own. */
  from: Base;
  /** Seconds left of the white "just hit" look. */
  flash: number;
}

interface Base {
  id: number;
  x: number;
  hp: number;
  maxHp: number;
  spawnIn: number;
  /** Soldiers sent so far; they come faster as it grows. */
  sent: number;
  flash: number;
  /** The next soldier it sends is a brute. Drawn one send early so the base can warn. */
  nextBrute: boolean;
}

interface Gate {
  bit: number;
  x: number;
  y: number;
  w: number;
  factor: number;
  /** Sideways speed; 0 for a gate that stays put. */
  vx: number;
  /** Seconds left of the glow after a soldier went through. */
  pulse: number;
}

interface Upgrade extends Choice {
  /** False when taking it would do nothing right now. */
  useful(): boolean;
  apply(): void;
}

// Limits and sizes, in pixels. Every collection is bounded.
export const MAX_FRIENDS = 380;
/** Spawns past this are skipped; measured to be reached only in the last seconds of a lost run. */
export const MAX_ENEMIES = 200;
export const MAX_PARTICLES = 96;
/** Line health at the start of a run. */
export const LINE_MAX = 10;
/** The most line health Reinforce can build up to. */
export const LINE_CAP = 16;
const MAX_POPUPS = 4;
const BASE_DEPTH = 56;
const GATE_H = 20;
/** Closest two gate rows may stand, so they never overlap on short screens. */
const ROW_GAP = GATE_H + 24;

// Your side.
/** Soldiers a second at the start. */
const DEPLOY_RATE = 7;
/** Soldier speed up the field, px/s. */
const MARCH_SPEED = 150;
const GATE_WIDTH = 96;
/** Soldiers touch an enemy within its radius plus this. */
const CONTACT = 5;

// The enemy's side. Speeds are in px/s, the same on every screen.
/** Health shared out among a wave's bases; grows by WAVE_GROWTH each wave. */
const WAVE_HP = 130;
const WAVE_GROWTH = 1.34;
/** Seconds between soldiers from a lone base, before the factors below. */
const SPAWN_EVERY = 1.7;
/** Wave 1 sends half as slowly again, to leave time to find the aim. */
const WAVE1_SLOW = 1.5;
/** Each wave after the first sends this much more often. */
const PACE_PER_WAVE = 0.94;
/** Each soldier a base has sent makes its next come this much sooner... */
const SENT_SPEEDUP = 0.975;
/** ...down to this gap in seconds. */
const PACE_MIN = 0.25;
const GRUNT_SPEED = 46;
const BRUTE_SPEED = 32;
const BRUTE_BITE = 3;

// The line.
const LINE_REPAIR_PER_WAVE = 1;
/** After a bite, enemies within SHOVE_RANGE of the line are thrown back SHOVE px, tapering to half at the edge of the range. */
const SHOVE = 80;
const SHOVE_RANGE = 120;
/** Seconds the line shows red, and the shove arc grows, after a bite. */
const HURT_TIME = 0.35;

// Waves.
/** A broken base routs what it sent from this fraction of the field nearest it. */
const ROUT_REACH = 0.5;
/** Seconds of "Wave N cleared" on the live field before the picker opens. */
const CLEAR_BEAT = 0.9;
/** Seconds a base's top flashes before it sends a brute. */
const BRUTE_WARN = 0.8;

// Upgrades.
const RAPID_BONUS = 0.2;
const SIEGE_BONUS = 0.4;
const REINFORCE = "Reinforce the line";
const REINFORCE_HEAL = 4;
const REINFORCE_ROOM = 2;
/** At this line health or less, Reinforce is always one of the three cards. */
const REINFORCE_SURE = 5;

// Showing what is coming, and teaching.
/** Enemies this close to the line get a mark on it, the nearest WARN_MARKS of them. */
const WARN_RANGE = 140;
const WARN_MARKS = 4;
/** The wave-1 hint shows for at least HINT_MIN s and until the stream first hits a base. */
const HINT_MIN = 7;
/** Seconds the later hints show from the start of their wave. */
const HINT_TIME = 6;
// Each hint shows only in a wave where what it says can be seen or done: the
// aim on wave 1, the bite and how to stop it on wave 2, and the rout in the
// first wave with two or more bases, only while two still stand.
const HINT_AIM = ["Hold and slide to aim your soldiers", "through a gate and into the base."] as const;
const HINT_BITE = ["Enemies that reach your line hurt it.", "Aim your soldiers at them to stop them."] as const;
const HINT_ROUT = ["Break a base while another still stands", "and its enemies in the far half flee."] as const;
/** At this line health or less the line, its pips and its label pulse red. */
const LINE_LOW = 3;

// The line's own marks: the deploy tab rides on the line, and the health pips
// and the "Line h/m" label sit in a row below the tab's lowest edge, so the
// tab can never cover them wherever the thumb is.
/** Half the deploy tab's width; the aim stops this far from the edges so the tab stays on screen. */
const TAB_HALF = 16;
const TAB_ABOVE = 14;
const TAB_BELOW = 10;
/** The pip row and the label are centred this far below the line. */
const MARKS_Y = 24;
const LABEL_SIZE = 13;
const LABEL_FONT = `700 ${LABEL_SIZE}px system-ui, sans-serif`;
/** Room kept for the label on the right of the pip row. */
const LABEL_ROOM = 84;
const PIP_H = 6;
const PIP_GAP = 4;

/** Where the line's marks sit. Exported for the layout test; the game computes it only when the line's maximum changes. */
export function lineMarks(width: number, lineY: number, lineMax: number) {
  return {
    /** The tab spans aimX - tabHalf to aimX + tabHalf; aimX runs from minAim to maxAim. */
    tab: { top: lineY - TAB_ABOVE, bottom: lineY + TAB_BELOW, half: TAB_HALF, minAim: TAB_HALF, maxAim: width - TAB_HALF },
    /** Pip i spans pipX + i * (pipW + pipGap) to that plus pipW, and pipY to pipY + pipH. */
    pipX: 20,
    pipY: lineY + MARKS_Y - PIP_H / 2,
    pipW: Math.min(22, (width - 40 - LABEL_ROOM) / lineMax - PIP_GAP),
    pipGap: PIP_GAP,
    pipH: PIP_H,
    /** Right-aligned at labelRight, vertically centred on labelY, at most labelRoom wide. */
    labelRight: width - 20,
    labelY: lineY + MARKS_Y,
    labelSize: LABEL_SIZE,
    labelRoom: LABEL_ROOM,
  };
}

// Colours (from the game palette). Enemy looks: 0 grunt, 1 tough grunt, 2 brute, 3 just hit.
const LOOK_FILL = ["#ff6b8b", "#ff6b8b", "#f0567c", "#ffd0da"];
const LOOK_RIM = ["#2a0f18", "#ffd0da", "#2a0f18", "#2a0f18"];
const FACTOR_TEXT = ["", "", "×2", "×3"];

/** A read-only snapshot of a run, for tests. Allocates; never called by the game itself. */
export interface HoldTheLineView {
  /** Game clock in seconds (the sum of dt while not waiting). */
  time: number;
  wave: number;
  /** Seconds since this wave began. */
  waveTime: number;
  lineHp: number;
  lineY: number;
  baseY: number;
  width: number;
  height: number;
  /** Bases destroyed, which is the score. */
  score: number;
  /** The upgrade picker is open. */
  waiting: boolean;
  /** In the "Wave N cleared" beat. */
  clearing: boolean;
  holding: boolean;
  aimX: number;
  hintShown: boolean;
  /** The hint's two lines joined by a space, or "" when none shows. */
  hint: string;
  friends: number;
  friendList: { x: number; y: number; used: number }[];
  bases: { id: number; x: number; halfWidth: number; hp: number; maxHp: number; sent: number }[];
  gates: { x: number; y: number; w: number; factor: number; vx: number }[];
  /** `from` is the id of the base that sent it. */
  enemies: { id: number; x: number; y: number; r: number; hp: number; speed: number; bite: number; brute: boolean; from: number }[];
  stats: { deployRate: number; gateWidth: number; siege: number; runners: number; lineMax: number };
  /** Enemies removed by mid-wave routs so far. */
  routed: number;
  /** Soldiers made by gates so far. */
  madeByGates: number;
  /** Live particles. */
  particles: number;
}

/** What the Reinforce card says: at LINE_CAP it can only heal. */
export function reinforceDetail(lineMax: number): string {
  return lineMax < LINE_CAP ? `The line holds ${REINFORCE_ROOM} more, and ${REINFORCE_HEAL} health comes back.` : `${REINFORCE_HEAL} health comes back to the line.`;
}

export function createHoldTheLine(env: GameEnv): GameInstance & { peek(): HoldTheLineView } {
  const { width, height } = env;
  const lineY = height - Math.max(110, height * 0.15);
  const baseY = Math.max(128, height * 0.17);
  const baseHalf = Math.min(46, width * 0.12);
  const view = makeView(width, lineY);
  const field = lineY - baseY;
  /** Where enemies appear and soldiers hit: the front of the bases. */
  const baseFront = baseY + BASE_DEPTH / 2;
  const maxGateWidth = Math.min(170, width * 0.45);

  const friends: Friend[] = [];
  const enemies: Enemy[] = [];
  const bases: Base[] = [];
  const gates: Gate[] = [];

  let wave = 1;
  let destroyed = 0;
  let lineHp = LINE_MAX;
  let lineMax = LINE_MAX;
  let aimX = width / 2;
  let holding = false;
  /** A touch began since the last update: a tap that ends within one frame still sends a soldier. */
  let tapped = false;
  let deployRate = DEPLOY_RATE;
  /** Soldiers owed to the stream; starts full so the very first touch sends one at once. */
  let deployDue = 1;
  let gateWidth = Math.min(GATE_WIDTH, width * 0.3);
  let siege = 1;
  /** 1 once Gate runners is taken: soldiers that passed two gates hit bases twice as hard. */
  let runners = 0;
  let time = 0;
  let waveTime = 0;
  let hurt = 0;
  let shake = 0;
  /** A question is open; nothing moves until it is answered. */
  let waiting = false;
  /** Seconds left of the wave-clear beat. */
  let clearing = 0;
  let routed = 0;
  let madeByGates = 0;
  let nextId = 1;
  /** A soldier has hit a base this run: the wave-1 hint has done its job. */
  let everHit = false;
  let shoveX = 0;
  let shoveT = 0;

  // Effects use their own random source (seeded once from the game's), so
  // drawing and effects can never change how a seeded run plays.
  let fxSeed = Math.floor(env.random() * 4294967296) >>> 0;
  function fxRandom(): number {
    fxSeed = (fxSeed + 0x6d2b79f5) >>> 0;
    let t = fxSeed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // Particles live in a fixed ring, in world coordinates; the oldest is overwritten.
  const particles = Array.from({ length: MAX_PARTICLES }, () => ({ x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, size: 3, color: "#fff" }));
  let nextParticle = 0;
  function burst(x: number, y: number, count: number, color: string, speed: number, size: number): void {
    for (let i = 0; i < count; i++) {
      const p = particles[nextParticle]!;
      nextParticle = (nextParticle + 1) % MAX_PARTICLES;
      const a = fxRandom() * Math.PI * 2;
      const v = speed * (0.4 + fxRandom() * 0.6);
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * v;
      p.vy = Math.sin(a) * v * 0.6 - speed * 0.3;
      p.life = p.max = 0.35 + fxRandom() * 0.35;
      p.size = size;
      p.color = color;
    }
  }

  // "+1" popups over broken bases, also a fixed ring.
  const popups = Array.from({ length: MAX_POPUPS }, () => ({ x: 0, life: 0, text: "" }));
  let nextPopup = 0;
  function popup(x: number, text: string): void {
    const p = popups[nextPopup]!;
    nextPopup = (nextPopup + 1) % MAX_POPUPS;
    p.x = x;
    p.life = 1;
    p.text = text;
  }

  // The "Line h/m" label is rebuilt only when it changes, and the marks' layout only when the maximum does.
  let lineText = "";
  let lineTextHp = -1;
  let lineTextMax = -1;
  let marks = lineMarks(width, lineY, lineMax);
  /** The first wave with two or more bases: the rout hint shows at its start. 0 until there is one. */
  let routHintWave = 0;

  function setUpWave(): void {
    // One base at first, then two, then three. Their health is one budget
    // shared out, so adding a base does not make the wave jump in size.
    const count = wave < 3 ? 1 : wave < 6 ? 2 : 3;
    const hp = Math.round((WAVE_HP * Math.pow(WAVE_GROWTH, wave - 1)) / count);
    const slot = width / count;
    for (let index = 0; index < count; index++) {
      // The very first base sits in the middle; after that they shift about.
      const room = Math.max(0, slot / 2 - baseHalf - 8);
      const jitter = wave === 1 ? 0 : (env.random() * 2 - 1) * room * 0.8;
      bases.push({ id: nextId++, x: slot * (index + 0.5) + jitter, hp, maxHp: hp, spawnIn: 1.4 + index * 0.6, sent: 0, flash: 0, nextBrute: false });
    }
    if (count >= 2 && routHintWave === 0) routHintWave = wave;

    // Each gate stands in front of a base, so a stream sent through it goes
    // on to hit that base. One row on wave 1, two on wave 2, three on waves
    // 3-5 and four after. Row r stands in front of base r % count, so from
    // wave 2 one base always has two gates in front of it to chain. From wave
    // 4 some gates slide across the whole field instead.
    const rows = wave < 2 ? 1 : wave < 3 ? 2 : wave < 6 ? 3 : 4;
    const top = baseY + Math.min(150, field * 0.3);
    const bottom = Math.max(top + (rows - 1) * ROW_GAP, lineY - 110);
    for (let row = 0; row < rows; row++) {
      const base = bases[row % count]!;
      const offset = (env.random() * 2 - 1) * gateWidth * 0.2;
      const moving = wave >= 4 && env.random() < 0.4;
      gates.push({
        bit: 1 << row,
        x: Math.max(8, Math.min(width - 8 - gateWidth, base.x + offset - gateWidth / 2)),
        y: rows === 1 ? (top + bottom) / 2 : bottom - ((bottom - top) * row) / (rows - 1),
        w: gateWidth,
        factor: row > 0 && env.random() < 0.4 ? 3 : 2,
        vx: moving ? (env.random() < 0.5 ? -1 : 1) * (35 + wave * 3) : 0,
        pulse: 0,
      });
    }
    waveTime = 0;
    env.setNote(`Wave ${wave} · line ${lineHp}/${lineMax}`);
  }

  // Repeatable upgrades are worth a little less each time they are taken.
  const taken = new Map<string, number>();
  function fading(title: string, bonus: number): number {
    const times = taken.get(title) ?? 0;
    taken.set(title, times + 1);
    return bonus / (1 + 0.5 * times);
  }

  const reinforce: Upgrade = {
    title: REINFORCE,
    // Set when offered: at LINE_CAP it only heals.
    detail: "",
    // Only when hurt: at full health a defensive card would be a wasted pick.
    useful: () => lineHp < lineMax,
    apply: () => {
      lineMax = Math.min(LINE_CAP, lineMax + REINFORCE_ROOM);
      lineHp = Math.min(lineMax, lineHp + REINFORCE_HEAL);
    },
  };
  const upgrades: Upgrade[] = [
    {
      title: "Rapid deploy",
      detail: "Send soldiers out faster.",
      useful: () => true,
      apply: () => {
        deployRate *= 1 + fading("Rapid deploy", RAPID_BONUS);
      },
    },
    {
      title: "Siege training",
      detail: "Soldiers do more damage to bases.",
      useful: () => true,
      apply: () => {
        siege *= 1 + fading("Siege training", SIEGE_BONUS);
      },
    },
    {
      title: "Wide gates",
      detail: "Multiplier gates are 20% wider.",
      useful: () => gateWidth < maxGateWidth,
      apply: () => {
        gateWidth = Math.min(maxGateWidth, gateWidth * 1.2);
      },
    },
    {
      title: "Gate runners",
      detail: "Soldiers that pass two gates hit bases twice as hard.",
      useful: () => runners < 1,
      apply: () => {
        runners = 1;
      },
    },
    reinforce,
  ];

  function openPicker(): void {
    waiting = true;
    const pool = upgrades.filter((upgrade) => upgrade.useful());
    const offer: Upgrade[] = [];
    // A badly hurt line always sees its card.
    if (lineHp <= REINFORCE_SURE && pool.includes(reinforce)) {
      offer.push(reinforce);
      pool.splice(pool.indexOf(reinforce), 1);
    }
    while (offer.length < 3 && pool.length > 0) offer.push(pool.splice(Math.floor(env.random() * pool.length), 1)[0]!);
    // A short offer is filled with Reinforce while it can still raise the line.
    if (offer.length < 3 && !offer.includes(reinforce) && lineMax < LINE_CAP) offer.push(reinforce);
    reinforce.detail = reinforceDetail(lineMax);
    void env.choose(`Wave ${wave} cleared`, offer).then((index) => {
      offer[index]!.apply();
      lineHp = Math.min(lineMax, lineHp + LINE_REPAIR_PER_WAVE);
      wave += 1;
      setUpWave();
      waiting = false;
    });
  }

  function baseFell(base: Base): void {
    bases.splice(bases.indexOf(base), 1);
    destroyed += 1;
    env.setScore(destroyed);
    env.buzz("light");
    shake = Math.max(shake, 5);
    burst(base.x, baseY + BASE_DEPTH / 2, 24, "#d65a78", 260, 7);
    burst(base.x, baseY + BASE_DEPTH / 2, 10, "#ffd166", 200, 5);
    // Rout: the soldiers it sent that are still in its half of the field flee.
    // Those already in your half keep coming. When the last base falls, every
    // enemy on the field goes, whichever base sent it, so the beat is empty.
    const reach = baseFront + ROUT_REACH * (lineY - baseFront);
    let fled = 0;
    for (let i = enemies.length - 1; i >= 0; i--) {
      const e = enemies[i]!;
      if (bases.length > 0 && (e.from !== base || e.y > reach)) continue;
      enemies.splice(i, 1);
      burst(e.x, e.y, 3, "#9aa3b5", 90, 2.5);
      if (bases.length > 0) fled += 1;
    }
    routed += fled;
    popup(base.x, fled > 0 ? `+1 · ${fled} fled` : "+1");
    if (bases.length === 0) {
      env.buzz("heavy");
      clearing = CLEAR_BEAT;
    }
  }

  /** The end of the wave-clear beat. Runs from update, never inside the soldier loop. */
  function finishClear(): void {
    clearing = 0;
    enemies.length = 0;
    gates.length = 0;
    // Soldiers carry on into the next wave, but with no gate credit: its gates reuse the same bits.
    for (const friend of friends) friend.used = 0;
    openPicker();
  }

  function aim(x: number): void {
    aimX = Math.max(TAB_HALF, Math.min(width - TAB_HALF, x));
  }

  /** Drawn size: grunts grow with their health, so a tough one reads as tough. Collision radius is unchanged. */
  function enemySize(enemy: Enemy): number {
    const size = enemy.brute ? 13 : 8 + Math.min(4, (enemy.hp - 1) * 1.5);
    return Math.max(4.5, size * view.scale(enemy.y));
  }

  /** Index into LOOK_FILL / LOOK_RIM. */
  function enemyLook(enemy: Enemy): number {
    return enemy.flash > 0 ? 3 : enemy.brute ? 2 : enemy.hp > 1 ? 1 : 0;
  }

  /** The base a soldier at x would hit. The aim lane uses it too, so the two cannot disagree. */
  function baseAt(x: number): Base | undefined {
    for (const candidate of bases) if (Math.abs(candidate.x - x) <= baseHalf + 4) return candidate;
    return undefined;
  }

  /** The hint showing now, if any. Never over the wave-clear beat or the picker. */
  function hint(): readonly [string, string] | null {
    if (waiting || clearing > 0) return null;
    if (wave === 1) return time < HINT_MIN || !everHit ? HINT_AIM : null;
    if (waveTime >= HINT_TIME) return null;
    if (wave === 2) return HINT_BITE;
    // Only while it can still happen: with one base left, breaking it ends the wave instead.
    if (wave === routHintWave && bases.length >= 2) return HINT_ROUT;
    return null;
  }

  setUpWave();

  return {
    peek: () => ({
      time,
      wave,
      waveTime,
      lineHp,
      lineY,
      baseY,
      width,
      height,
      score: destroyed,
      waiting,
      clearing: clearing > 0,
      holding,
      aimX,
      hintShown: hint() !== null,
      hint: hint()?.join(" ") ?? "",
      friends: friends.length,
      friendList: friends.map(({ x, y, used }) => ({ x, y, used })),
      bases: bases.map(({ id, x, hp, maxHp, sent }) => ({ id, x, halfWidth: baseHalf, hp, maxHp, sent })),
      gates: gates.map(({ x, y, w, factor, vx }) => ({ x, y, w, factor, vx })),
      enemies: enemies.map(({ id, x, y, r, hp, speed, bite, brute, from }) => ({ id, x, y, r, hp, speed, bite, brute, from: from.id })),
      stats: { deployRate, gateWidth, siege, runners, lineMax },
      routed,
      madeByGates,
      particles: particles.reduce((n, p) => n + (p.life > 0 ? 1 : 0), 0),
    }),

    pointerDown(x) {
      holding = true;
      tapped = true;
      aim(x);
    },

    pointerMove(x) {
      if (holding) aim(x);
    },

    pointerUp() {
      holding = false;
    },

    // The shell cancels the touch when it pauses, asks a question or ends the
    // run. That is not a tap: a touch latched since the last update must not
    // send a soldier when play resumes.
    pointerCancel() {
      holding = false;
      tapped = false;
    },

    update(dt) {
      if (waiting) return;
      time += dt;
      waveTime += dt;
      hurt = Math.max(0, hurt - dt);
      shake = Math.max(0, shake - dt * 30);
      shoveT = Math.max(0, shoveT - dt);
      for (const p of particles) {
        if (p.life <= 0) continue;
        p.life -= dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vy += 300 * dt;
      }
      for (const p of popups) if (p.life > 0) p.life -= dt / 1.1;

      // Deploy while the finger is down. The next soldier gets ready while the
      // finger is up, so a quick tap always sends one, but tapping can never
      // beat holding. A touch that began and ended since the last frame counts.
      const sending = holding || tapped;
      tapped = false;
      deployDue = Math.min(sending ? Infinity : 1, deployDue + deployRate * dt);
      while (sending && deployDue >= 1) {
        deployDue -= 1;
        if (friends.length < MAX_FRIENDS) friends.push({ x: aimX + (env.random() - 0.5) * 10, y: lineY - 8, used: 0 });
        if (!holding) break;
      }

      for (const gate of gates) {
        gate.pulse = Math.max(0, gate.pulse - dt);
        gate.x += gate.vx * dt;
        if (gate.x < 8 || gate.x + gate.w > width - 8) {
          gate.vx = -gate.vx;
          gate.x = Math.max(8, Math.min(width - 8 - gate.w, gate.x));
        }
      }

      if (clearing > 0) {
        // The wave-clear beat: no bases and no enemies, but soldiers, gates
        // and effects keep moving.
        clearing -= dt;
        if (clearing <= 0) {
          finishClear();
          return;
        }
      } else {
        // Bases send soldiers, faster the longer they stand.
        for (const base of bases) {
          base.flash = Math.max(0, base.flash - dt);
          base.spawnIn -= dt;
          if (base.spawnIn <= 0) {
            base.sent += 1;
            // With more bases each sends a little less often.
            const pace = SPAWN_EVERY * (wave === 1 ? WAVE1_SLOW : Math.pow(PACE_PER_WAVE, wave - 1)) * Math.sqrt(bases.length);
            base.spawnIn = Math.max(PACE_MIN, pace * Math.pow(SENT_SPEEDUP, base.sent));
            // Whether the next send is a brute is drawn now, so the base can warn before it.
            const brute = base.nextBrute;
            base.nextBrute = wave >= 3 && env.random() < Math.min(0.35, 0.08 + wave * 0.025);
            // Later waves, and bases left standing, send tougher soldiers.
            const tough = Math.floor(wave / 6) + Math.floor(base.sent / 40);
            const x = Math.max(14, Math.min(width - 14, base.x + (env.random() - 0.5) * baseHalf * 2.6));
            if (enemies.length < MAX_ENEMIES) {
              enemies.push({
                id: nextId++,
                x,
                y: baseFront,
                r: brute ? 12 : 6,
                hp: brute ? 3 + wave + tough * 2 : 1 + tough,
                speed: brute ? BRUTE_SPEED : GRUNT_SPEED,
                bite: brute ? BRUTE_BITE : 1,
                brute,
                from: base,
                flash: 0,
              });
            }
          }
        }

        // Enemies walk at the line. All of them walk before any bite is
        // settled, so who bites and how far the shove throws each one never
        // depend on the order they are stored in.
        for (const enemy of enemies) {
          enemy.flash = Math.max(0, enemy.flash - dt);
          enemy.y += enemy.speed * dt;
        }
        // Every enemy at the line does its full damage, then the line throws
        // back every enemy near it, once per bite, so the last few points of
        // health are a fight rather than a blink. Pixels, not a share of the
        // field: enemies walk in px/s, so this is the same relief on every screen.
        let bites = 0;
        for (let index = enemies.length - 1; index >= 0; index--) {
          const enemy = enemies[index]!;
          if (enemy.y < lineY) continue;
          enemies.splice(index, 1);
          bites += 1;
          lineHp = Math.max(0, lineHp - enemy.bite);
          shoveX = enemy.x;
          shake = Math.max(shake, enemy.brute ? 7 : 3);
          burst(enemy.x, lineY, 6, "#ff6b8b", 140, 3);
        }
        if (bites > 0) {
          hurt = HURT_TIME;
          shoveT = HURT_TIME;
          for (let bite = 0; bite < bites; bite++) {
            for (const other of enemies) {
              const gap = lineY - other.y;
              if (gap < SHOVE_RANGE) other.y -= SHOVE * (1 - gap / (2 * SHOVE_RANGE));
            }
          }
          env.buzz("light");
          if (lineHp <= 0) {
            env.setNote(`Reached wave ${wave}`);
            env.end();
            return;
          }
          env.setNote(`Wave ${wave} · line ${lineHp}/${lineMax}`);
        }
      }

      // Soldiers march straight up, multiply at gates, trade with enemies and
      // hit a base if their column leads to one.
      for (let index = friends.length - 1; index >= 0; index--) {
        const friend = friends[index]!;
        const before = friend.y;
        friend.y -= MARCH_SPEED * dt;
        // Crossing a gate's middle between two frames counts, however low the frame rate.
        for (const gate of gates) {
          const mid = gate.y + GATE_H / 2;
          if (friend.used & gate.bit || before < mid || friend.y >= mid) continue;
          if (friend.x < gate.x || friend.x > gate.x + gate.w) continue;
          friend.used |= gate.bit;
          gate.pulse = 0.12;
          for (let copy = 1; copy < gate.factor && friends.length < MAX_FRIENDS; copy++) {
            madeByGates += 1;
            friends.push({ x: Math.max(6, Math.min(width - 6, friend.x + (env.random() - 0.5) * 30)), y: friend.y + env.random() * 12, used: friend.used });
          }
        }

        let gone = friend.y < -10;
        for (let other = enemies.length - 1; other >= 0 && !gone; other--) {
          const enemy = enemies[other]!;
          if (Math.hypot(enemy.x - friend.x, enemy.y - friend.y) > enemy.r + CONTACT) continue;
          gone = true;
          enemy.hp -= 1;
          enemy.flash = 0.08;
          if (enemy.hp <= 0) {
            enemies.splice(other, 1);
            burst(enemy.x, enemy.y, enemy.brute ? 8 : 3, "#ff6b8b", enemy.brute ? 150 : 90, enemy.brute ? 4 : 2.5);
          }
        }
        // Only a soldier crossing the front this frame can hit: one already
        // behind it (carried over from the last wave, past where a base now
        // stands) marches on off the field.
        if (!gone && before > baseFront && friend.y <= baseFront) {
          const base = baseAt(friend.x);
          if (base) {
            gone = true;
            everHit = true;
            // Two or more bits in `used`: it came through two gates.
            const runner = runners > 0 && (friend.used & (friend.used - 1)) !== 0;
            base.hp -= siege * (runner ? 2 : 1);
            base.flash = 0.08;
            if (base.hp <= 0) baseFell(base);
          }
        }
        if (gone) friends.splice(index, 1);
      }
    },

    render(ctx) {
      // The field shakes after a bite or a base kill. The offset comes from
      // time, never from env.random, so drawing cannot change a run.
      ctx.save();
      if (shake > 0) ctx.translate(Math.sin(time * 91) * shake * 0.5, Math.cos(time * 73) * shake * 0.5);
      drawGround(ctx, view, width, height, lineY);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // Aim lane: where the stream goes, faint; green when it leads into a base.
      if (holding || (wave === 1 && !everHit)) {
        ctx.fillStyle = baseAt(aimX) ? "rgba(126,231,135,0.13)" : "rgba(255,255,255,0.06)";
        ctx.beginPath();
        ctx.moveTo(view.x(aimX - 10, lineY), view.y(lineY));
        ctx.lineTo(view.x(aimX + 10, lineY), view.y(lineY));
        ctx.lineTo(view.x(aimX + 10, baseFront), view.y(baseFront));
        ctx.lineTo(view.x(aimX - 10, baseFront), view.y(baseFront));
        ctx.closePath();
        ctx.fill();
      }

      for (const base of bases) {
        const back = baseY - BASE_DEPTH / 2;
        const lit = base.flash > 0;
        // The top flashes yellow just before a brute comes out.
        const warn = base.nextBrute && base.spawnIn <= BRUTE_WARN && Math.sin(time * 30) > 0;
        const [cx, cy, sc] = drawBox(ctx, view, base.x - baseHalf, back, baseHalf * 2, BASE_DEPTH, 60, lit ? "#b8405c" : "#8f3550", warn ? "#ffd166" : lit ? "#ec8aa0" : "#b8405c");
        drawLabel(ctx, String(Math.max(0, Math.ceil(base.hp))), cx, cy + 1, 20, sc, "#fff", 700);
        // The health bar floats above the back edge of the box's top.
        const w = baseHalf * 2 * sc;
        const barY = view.y(back) - 60 * view.scale(back) - 14 * sc;
        ctx.fillStyle = "rgba(255,255,255,0.15)";
        ctx.fillRect(cx - w / 2, barY, w, 8 * sc);
        ctx.fillStyle = "#ffd166";
        ctx.fillRect(cx - w / 2, barY, w * Math.max(0, base.hp / base.maxHp), 8 * sc);
      }

      // Far to near without sorting or allocating: `gates` is built near to
      // far, so walk it backwards, and before each gate draw the units in the
      // band between it and the gate before. A last band holds the rest.
      let from = -Infinity;
      for (let g = 0; g <= gates.length; g++) {
        const gate = g < gates.length ? gates[gates.length - 1 - g]! : null;
        const to = gate ? gate.y + GATE_H / 2 : Infinity;
        // Enemies in the band, batched: one shadow path, then one body path per look.
        ctx.fillStyle = "rgba(0,0,0,0.35)";
        ctx.beginPath();
        for (const enemy of enemies) {
          if (enemy.y <= from || enemy.y > to) continue;
          const r = enemySize(enemy);
          const ex = view.x(enemy.x, enemy.y);
          const ey = view.y(enemy.y) + r * 0.15;
          ctx.moveTo(ex + r * 1.05, ey);
          ctx.ellipse(ex, ey, r * 1.05, r * 0.42, 0, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.lineWidth = 1.5;
        for (let look = 0; look < LOOK_FILL.length; look++) {
          ctx.fillStyle = LOOK_FILL[look]!;
          ctx.strokeStyle = LOOK_RIM[look]!;
          ctx.beginPath();
          let any = false;
          for (const enemy of enemies) {
            if (enemy.y <= from || enemy.y > to || enemyLook(enemy) !== look) continue;
            any = true;
            const r = enemySize(enemy);
            const ex = view.x(enemy.x, enemy.y);
            const ey = view.y(enemy.y) - r * 0.95;
            ctx.moveTo(ex, ey - r * 1.15);
            ctx.lineTo(ex + r * 1.05, ey);
            ctx.lineTo(ex, ey + r * 1.15);
            ctx.lineTo(ex - r * 1.05, ey);
            ctx.closePath();
          }
          if (!any) continue;
          ctx.fill();
          ctx.stroke();
        }
        // Brutes show their health; grunts show toughness by size and rim instead.
        for (const enemy of enemies) {
          if (!enemy.brute || enemy.y <= from || enemy.y > to) continue;
          const r = enemySize(enemy);
          drawLabel(ctx, String(enemy.hp), view.x(enemy.x, enemy.y), view.y(enemy.y) - r * 0.95 + 1, 12, view.scale(enemy.y), "#fff", 700);
        }
        // All soldiers in the band as one path.
        ctx.fillStyle = "#4cc2ff";
        ctx.beginPath();
        for (const friend of friends) {
          if (friend.y <= from || friend.y > to) continue;
          const size = Math.max(2.8, 4.5 * view.scale(friend.y));
          const sx = view.x(friend.x, friend.y);
          const sy = view.y(friend.y) - size * 0.85;
          ctx.moveTo(sx + size, sy);
          ctx.arc(sx, sy, size, 0, Math.PI * 2);
        }
        ctx.fill();
        if (gate) {
          const glow = gate.pulse > 0;
          const [gx, gy, gs] = drawGate(ctx, view, gate.x, gate.y + GATE_H / 2, gate.w, 62, glow ? "rgba(70,150,195,0.95)" : "rgba(40,110,150,0.92)", glow ? "#bfeaff" : "#4cc2ff");
          drawLabel(ctx, FACTOR_TEXT[gate.factor] ?? "", gx, gy + 1, 22, gs, "#f2f4f8");
        }
        from = to;
      }

      for (const p of particles) {
        if (p.life <= 0) continue;
        ctx.globalAlpha = Math.min(1, (p.life / p.max) * 1.5);
        ctx.fillStyle = p.color;
        const sz = Math.max(2.5, p.size * view.scale(p.y));
        ctx.fillRect(view.x(p.x, p.y) - sz / 2, view.y(p.y) - sz / 2 - 6, sz, sz);
      }
      ctx.globalAlpha = 1;
      ctx.restore();

      // Everything from here on stays still while the field shakes.
      // The line: red while hurt, pulsing red when low.
      const low = lineHp <= LINE_LOW;
      ctx.fillStyle = hurt > 0 || low ? "#ff6b8b" : "rgba(126,231,135,0.45)";
      ctx.globalAlpha = hurt <= 0 && low ? 0.45 + 0.4 * Math.abs(Math.sin(time * 5)) : 1;
      ctx.fillRect(0, lineY, width, 3);
      // Marks on the line under the WARN_MARKS enemies nearest it: each pass
      // finds the lowest enemy above the previous mark, with no allocation.
      ctx.fillStyle = "#ff6b8b";
      let floor = Infinity;
      for (let m = 0; m < WARN_MARKS; m++) {
        let pick: Enemy | null = null;
        for (const e of enemies) if (e.y < floor && lineY - e.y <= WARN_RANGE && (!pick || e.y > pick.y)) pick = e;
        if (!pick) break;
        floor = pick.y;
        const half = pick.brute ? 13 : 7;
        ctx.globalAlpha = 0.25 + 0.65 * (1 - (lineY - pick.y) / WARN_RANGE);
        ctx.fillRect(pick.x - half, lineY - 2, half * 2, 7);
      }
      ctx.globalAlpha = 1;
      // The shove: an arc rippling out from the bite.
      if (shoveT > 0) {
        const k = 1 - shoveT / HURT_TIME;
        ctx.globalAlpha = 0.8 * (1 - k);
        ctx.strokeStyle = "#f2f4f8";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.ellipse(shoveX, lineY, 20 + 90 * k, 8 + 30 * k, 0, Math.PI, Math.PI * 2);
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
      // The deploy point on the line. Drawn before the pips and the label,
      // which sit below its lowest edge, so nothing of theirs is ever under it.
      const tab = marks.tab;
      ctx.fillStyle = holding ? "#4cc2ff" : "#2f6f92";
      ctx.beginPath();
      ctx.roundRect(aimX - tab.half, tab.top, tab.half * 2, tab.bottom - tab.top, 7);
      ctx.fill();

      // Health pips share the row with the label, which keeps LABEL_ROOM px
      // on the right; they shrink as Reinforce adds more.
      if (lineMax !== lineTextMax) marks = lineMarks(width, lineY, lineMax);
      const pulse = low ? 0.55 + 0.45 * Math.abs(Math.sin(time * 5)) : 1;
      for (let index = 0; index < lineMax; index++) {
        const live = index < lineHp;
        ctx.fillStyle = live ? (low ? "#ff6b8b" : "#7ee787") : "rgba(255,255,255,0.12)";
        ctx.globalAlpha = live ? pulse : 1;
        ctx.fillRect(marks.pipX + index * (marks.pipW + marks.pipGap), marks.pipY, marks.pipW, marks.pipH);
      }
      ctx.globalAlpha = 1;
      if (lineHp !== lineTextHp || lineMax !== lineTextMax) {
        lineTextHp = lineHp;
        lineTextMax = lineMax;
        lineText = `Line ${lineHp}/${lineMax}`;
      }
      ctx.fillStyle = low ? "#ff6b8b" : "rgba(255,255,255,0.6)";
      ctx.font = LABEL_FONT;
      ctx.textAlign = "right";
      ctx.fillText(lineText, marks.labelRight, marks.labelY);
      ctx.textAlign = "center";

      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font = "700 16px system-ui, sans-serif";
      ctx.fillText(`Wave ${wave}`, width / 2, 34);

      // "+1" over each broken base, rising and fading.
      // Both are outlined in the ground colour so the soldier stream under
      // them cannot cut through the letters.
      ctx.font = "800 18px system-ui, sans-serif";
      ctx.fillStyle = "#ffd166";
      ctx.strokeStyle = "rgba(11,13,19,0.85)";
      ctx.lineJoin = "round";
      ctx.lineWidth = 4;
      for (const p of popups) {
        if (p.life <= 0) continue;
        ctx.globalAlpha = Math.min(1, p.life * 2);
        const px = Math.max(70, Math.min(width - 70, view.x(p.x, baseY)));
        const py = view.y(baseFront) + 22 - (1 - p.life) * 24;
        ctx.strokeText(p.text, px, py);
        ctx.fillText(p.text, px, py);
      }
      ctx.globalAlpha = 1;
      if (clearing > 0) {
        ctx.font = "800 26px system-ui, sans-serif";
        ctx.lineWidth = 5;
        ctx.strokeText(`Wave ${wave} cleared`, width / 2, (baseY + lineY) / 2);
        ctx.fillText(`Wave ${wave} cleared`, width / 2, (baseY + lineY) / 2);
      }

      // Hints: outlined text with no box, in the open ground above the thumb,
      // so the stream stays visible through it.
      const lines = hint();
      if (lines) {
        const [first, second] = lines;
        ctx.font = "700 15px system-ui, sans-serif";
        ctx.lineJoin = "round";
        ctx.lineWidth = 4;
        ctx.strokeStyle = "rgba(11,13,19,0.85)";
        ctx.fillStyle = "rgba(242,244,248,0.9)";
        ctx.strokeText(first, width / 2, lineY - 99);
        ctx.fillText(first, width / 2, lineY - 99);
        ctx.strokeText(second, width / 2, lineY - 79);
        ctx.fillText(second, width / 2, lineY - 79);
      }
      ctx.textBaseline = "alphabetic";
    },
  };
}

export const holdTheLine: GameDef = {
  id: "hold-the-line",
  name: "Hold the Line",
  tagline: "Send soldiers through the gates to break the bases.",
  color: "#7ee787",
  scoreLabel: "Bases destroyed",
  create: createHoldTheLine,
  preview(player) {
    // Hold under the first gate until the base is nearly broken and an enemy is near the line.
    player.down(player.width / 2, player.height - 100);
    player.wait(9.2);
  },
};
