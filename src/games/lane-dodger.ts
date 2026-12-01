import type { GameDef, GameEnv, GameInstance } from "../shell/types.ts";

// Lane Dodger: three lanes, a car at the bottom and rows of obstacles coming
// down ever faster. Each row blocks one or two lanes. The score is the number
// of rows passed.

type Kind = "normal" | "setup" | "cross";

interface Row {
  /** Spawn index, from 0. */
  id: number;
  y: number;
  /** Which of the three lanes hold an obstacle. */
  blocked: [boolean, boolean, boolean];
  /** Built once at spawn so drawing makes no strings. */
  color: string;
  /** "setup" leaves only an edge open; the "cross" row after it is open only at the far edge. */
  kind: Kind;
  /** The lane the player is in before this row: where a crossover's chevrons start. */
  from: number;
  /** Distance from this row's top to the top of the row before it (below it). */
  gap: number;
  passed: boolean;
}

/** A read-only snapshot of a run, for tests. */
export interface LaneDodgerView {
  /** Game clock in seconds (the sum of dt). */
  time: number;
  /** Target lane, 0..2. */
  lane: number;
  carX: number;
  carY: number;
  carW: number;
  carH: number;
  blockH: number;
  rowGap: number;
  freeRun: number;
  laneXs: number[];
  /** Pixels per second. */
  speed: number;
  /** Seconds to change lane between two rows: 1 / rateAt(time). */
  window: number;
  /** Rows passed, which is the score. */
  passed: number;
  touching: boolean;
  /** In the crash hold, or ended. */
  crashed: boolean;
  /** env.end() has been called. */
  ended: boolean;
  crashKind: Kind | null;
  hint: boolean;
  rows: { id: number; y: number; blocked: boolean[]; kind: Kind; gap: number; passed: boolean }[];
}

const LANES = 3;
/** The car starts in the middle lane, and the first row always leaves it open. */
const START_LANE = 1;
// Sliding the thumb this far changes one lane. Carrying on the same way
// changes another lane for every further SLIDE_MORE, so a short slide is one
// lane and a long one is two, all without lifting.
const SLIDE_FIRST = 22;
const SLIDE_MORE = 46;
/** A press shorter than this, without a slide, is a tap; a longer one is a resting thumb. */
const TAP_MAX = 0.5;
/** Bounds the slide loop so a bad position can never hang a frame. */
const MAX_STEPS = 64;

// Layout. Rows sit 0.44 of the screen height apart, but never closer than
// GAP_PER_BODY times the road one row takes up, so short screens are not
// cramped. 2.39 sits just under the 390x844 ratio, which leaves that size and
// every taller one on 0.44 of the height.
const ROW_GAP_OF_HEIGHT = 0.44;
const GAP_PER_BODY = 2.39;
/** Forgiving hitbox: a graze of this many pixels front or back is not a crash. */
const HIT_Y = 6;
/** ...and the car must overlap a block by more than this sideways. */
const HIT_X = 8;
/**
 * How quickly the car eases toward its lane: each frame it closes
 * 1 - exp(-CAR_FOLLOW * dt) of the distance left, so its path depends only on
 * the time passed, not the frame rate. At 60 fps that is 22/60 of the way per
 * frame (about 27.4 per second).
 */
const CAR_FOLLOW = 60 * Math.log(60 / 38);
const DASH_PERIOD = 64;

// Pace. Speed is counted in free runs (the stretch between one row clearing
// the car and the next one reaching it), so the time to switch lanes is the
// same on every screen: 0.655 s at the start, 0.233 s after about 66 s, then
// slowly down to 0.19 s at about 5 minutes. On 390x844 the first 66 s are as
// before (330 px/s, +9 px/s each second, up to 928 px/s).
const START_RATE = 1.526;
const RAMP = 0.0416;
const MAX_RATE = 4.292;
/** After the cap the game still gets harder, at a tenth of the pace... */
const TAIL_RAMP = 0.0042;
/** ...until the window between rows is this short. */
const FLOOR_WINDOW = 0.19;
const T_CAP = (MAX_RATE - START_RATE) / RAMP;
/**
 * The first row reaches the car this many seconds in. It always leaves the
 * starting lane open, so the first row that can need a move is the second.
 */
const FIRST_ARRIVAL = 1.8;

// Rows. The chance that a row blocks both other lanes rises with the score.
const BOTH_START = 0.2;
const BOTH_PER_ROW = 0.012;
const BOTH_MAX = 0.65;
/** A crossover, where the gap jumps to the far edge, comes every this many rows. */
const CROSS_EVERY = 20;
/** A crossover's free window, as a multiple of the normal one. */
const CROSS_WINDOW = 1.5;

// Crash. The road freezes, shakes and flashes the block that was hit, and the
// game-over screen comes after CRASH_HOLD so the player can see why.
const CRASH_HOLD = 0.4;
const SHAKE_TIME = 0.25;
const SHAKE_PX = 6;
const FLASH_TIME = 0.08;

/** The hint stays until this many rows have passed. */
const HINT_ROWS = 3;

/** Free runs per second after `t` seconds of play. The free window is 1 / rate. */
export function rateAt(t: number): number {
  if (t <= T_CAP) return START_RATE + RAMP * t;
  return Math.min(MAX_RATE + TAIL_RAMP * (t - T_CAP), 1 / FLOOR_WINDOW);
}

export function createLaneDodger(env: GameEnv): GameInstance & { peek(): LaneDodgerView } {
  const { width, height } = env;
  const roadW = Math.min(width - 32, 360);
  const roadX = (width - roadW) / 2;
  const laneW = roadW / LANES;
  const carW = laneW * 0.56;
  const carH = carW * 1.5;
  const carY = height - carH - Math.max(90, height * 0.14);
  const blockH = carW;
  /** The stretch of road a row "occupies" for the hitbox. */
  const body = blockH + carH - 2 * HIT_Y;
  const rowGap = Math.max(height * ROW_GAP_OF_HEIGHT, body * GAP_PER_BODY);
  /** Free road between two rows: always at least 1.39 bodies. */
  const freeRun = rowGap - body;
  const crossGap = rowGap + freeRun * (CROSS_WINDOW - 1);

  const rows: Row[] = [];
  let lane = START_LANE;
  let carX = laneX(START_LANE);
  let time = 0;
  let speed = freeRun * rateAt(0);
  let passed = 0;
  let scroll = 0;

  // Generator state.
  /** The lane the generator keeps open; it drifts by at most one per row. */
  let safeLane = START_LANE;
  /** Open lanes of the last spawned row. */
  let prevOpen = [true, true, true];
  let spawned = 0;
  /** The newest row's y, kept apart from `rows` because it may be removed below the screen. */
  let tailY = 0;
  /** Spawn index of the next crossover row; its setup row comes just before it. */
  let crossAt = CROSS_EVERY;

  // Touch state.
  /** Where the next lane change is measured from while a thumb is down. */
  let anchorX: number | null = null;
  let downAt = 0;
  /** Direction of the last lane change in this touch; 0 before the first. */
  let slid = 0;

  // Crash state.
  let crashedAt = -1;
  let hit: Row | null = null;
  let hitLane = -1;
  let ended = false;

  function laneX(index: number): number {
    return roadX + laneW * index + laneW / 2;
  }

  function crashed(): boolean {
    return crashedAt >= 0;
  }

  /** Distance from the row with this spawn index back to the one before it. */
  function gapFor(index: number): number {
    return index === crossAt ? crossGap : rowGap;
  }

  /** True when every open lane of the last row has an open lane within one lane of it in `blocked`. */
  function fair(blocked: boolean[]): boolean {
    for (let from = 0; from < LANES; from++) {
      if (!prevOpen[from]) continue;
      let ok = false;
      for (let to = Math.max(0, from - 1); to <= Math.min(LANES - 1, from + 1); to++) {
        if (!blocked[to]) ok = true;
      }
      if (!ok) return false;
    }
    return true;
  }

  /** Lanes within one lane of every open lane of the last row. Never empty. */
  function reachable(): number[] {
    const out: number[] = [];
    for (let to = 0; to < LANES; to++) {
      let ok = true;
      for (let from = 0; from < LANES; from++) if (prevOpen[from] && Math.abs(from - to) > 1) ok = false;
      if (ok) out.push(to);
    }
    return out;
  }

  // Every row's gap can be reached in one lane change from any gap of the row
  // before, except a crossover, which is announced by chevrons and given extra
  // room. The first row leaves the starting lane open, so a player still
  // reading the hint passes it without moving. Every row draws the same four
  // random numbers in the same order, whatever the branch, so seeded runs and
  // the menu picture stay stable.
  function spawn(y: number): void {
    const id = spawned;
    const kind: Kind = id === crossAt - 1 ? "setup" : id === crossAt ? "cross" : "normal";
    const blocked: [boolean, boolean, boolean] = [false, false, false];
    const from = safeLane;
    const gap = gapFor(id); // before crossAt moves on
    const drift = Math.floor(env.random() * 3) - 1;
    const bothRoll = env.random();
    const pick = env.random();
    const hue = 340 + env.random() * 50;

    if (kind === "cross") {
      safeLane = LANES - 1 - safeLane;
      for (let index = 0; index < LANES; index++) blocked[index] = index !== safeLane;
      crossAt += CROSS_EVERY;
    } else if (kind === "setup") {
      const edges = reachable().filter((index) => index !== 1);
      if (edges.length === 0) {
        // Only after a row open at both edges: open the middle and put the
        // setup and crossover one row later, when both edges are reachable.
        safeLane = 1;
        crossAt += 1;
      } else {
        safeLane = edges.length === 1 || pick < 0.5 ? edges[0]! : edges[1]!;
      }
      for (let index = 0; index < LANES; index++) blocked[index] = index !== safeLane;
    } else {
      let next = id === 0 ? START_LANE : Math.max(0, Math.min(LANES - 1, safeLane + drift));
      const both = bothRoll < Math.min(BOTH_START + passed * BOTH_PER_ROW, BOTH_MAX);
      const fill = (open: number) => {
        const low = open === 0 ? 1 : 0;
        const high = open === 2 ? 1 : 2;
        blocked[0] = blocked[1] = blocked[2] = false;
        if (both) blocked[low] = blocked[high] = true;
        else blocked[pick < 0.5 ? low : high] = true;
      };
      fill(next);
      if (!fair(blocked) && !both) {
        // Block the other lane beside the open one instead.
        const low = next === 0 ? 1 : 0;
        const high = next === 2 ? 1 : 2;
        blocked[low] = !blocked[low];
        blocked[high] = !blocked[high];
      }
      if (!fair(blocked)) {
        // Move the open lane to the nearest lane every last gap can reach.
        next = reachable().reduce((best, index) => (Math.abs(index - next) < Math.abs(best - next) ? index : best));
        fill(next);
      }
      safeLane = next;
    }

    prevOpen = [!blocked[0], !blocked[1], !blocked[2]];
    spawned += 1;
    tailY = y;
    rows.push({ id, y, blocked, color: `hsl(${hue} 80% 60%)`, kind, from, gap, passed: false });
  }

  function move(delta: number): void {
    const next = Math.max(0, Math.min(LANES - 1, lane + delta));
    if (next !== lane) {
      lane = next;
      env.buzz("light");
    }
  }

  function crash(row: Row, index: number): void {
    crashedAt = time;
    hit = row;
    hitLane = index;
    anchorX = null;
  }

  // The first row is already on its way and reaches the car's hitbox about
  // FIRST_ARRIVAL seconds in, on every screen.
  spawn(carY + HIT_Y - blockH - speed * FIRST_ARRIVAL);

  return {
    pointerDown(x) {
      if (crashed()) return;
      // A press at a bad position starts no touch at all.
      anchorX = Number.isFinite(x) ? x : null;
      downAt = time;
      slid = 0;
    },

    pointerMove(x) {
      if (anchorX === null || !Number.isFinite(x)) return;
      // One lane per step of thumb travel. The anchor follows each step, so
      // sliding back the other way responds straight away.
      for (let step = 0; step < MAX_STEPS; step++) {
        const dx = x - anchorX;
        const direction = dx > 0 ? 1 : -1;
        const needed = direction === slid ? SLIDE_MORE : SLIDE_FIRST;
        if (Math.abs(dx) < needed) break;
        anchorX += direction * needed;
        slid = direction;
        move(direction);
      }
    },

    pointerUp(x) {
      // A quick tap without a slide steers towards the side that was tapped.
      // Lifting a thumb that was only resting does nothing.
      if (anchorX !== null && slid === 0 && time - downAt <= TAP_MAX && Number.isFinite(x)) move(x < width / 2 ? -1 : 1);
      anchorX = null;
    },

    pointerCancel() {
      // An interrupted touch is not a tap.
      anchorX = null;
    },

    update(dt) {
      time += dt;
      if (crashed()) {
        // Hold the crash picture, then end the run exactly once.
        if (!ended && time - crashedAt >= CRASH_HOLD - 1e-6) {
          ended = true;
          // Set only now: the shell shows the note on every overlay, and a
          // pause during the hold must not say "Survived".
          const secs = Math.floor(crashedAt);
          env.setNote(`Survived ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`);
          env.end();
        }
        return;
      }

      speed = freeRun * rateAt(time);
      scroll = (scroll + speed * dt) % DASH_PERIOD;
      carX += (laneX(lane) - carX) * (1 - Math.exp(-CAR_FOLLOW * dt));
      tailY += speed * dt;

      for (const row of rows) {
        row.y += speed * dt;

        if (!row.passed && row.y > carY + carH) {
          row.passed = true;
          passed += 1;
          env.setScore(passed);
        }

        const overlapsY = row.y + blockH > carY + HIT_Y && row.y < carY + carH - HIT_Y;
        if (!overlapsY) continue;
        for (let index = 0; index < LANES; index++) {
          if (row.blocked[index] && Math.abs(laneX(index) - carX) < carW - HIT_X) {
            crash(row, index);
            return;
          }
        }
      }

      // Spawn from the newest row's own position, which may already be below
      // the screen when a gap is taller than the screen.
      while (tailY > gapFor(spawned) - blockH) spawn(tailY - gapFor(spawned));
      while (rows.length > 0 && rows[0]!.y > height) rows.shift();
    },

    render(ctx) {
      ctx.fillStyle = "#12141c";
      ctx.fillRect(0, 0, width, height);

      const since = crashed() ? time - crashedAt : -1;
      const shake = since >= 0 ? Math.max(0, 1 - since / SHAKE_TIME) : 0;
      ctx.save();
      if (shake > 0) {
        ctx.translate(SHAKE_PX * shake * Math.sin(since * 95), SHAKE_PX * 0.6 * shake * Math.cos(since * 73));
      }

      ctx.fillStyle = "#1c1f2b";
      ctx.fillRect(roadX, 0, roadW, height);

      ctx.fillStyle = "rgba(255,255,255,0.14)";
      for (let index = 1; index < LANES; index++) {
        for (let y = scroll - DASH_PERIOD; y < height; y += DASH_PERIOD) {
          ctx.fillRect(roadX + laneW * index - 2, y, 4, 30);
        }
      }

      // The hint sits on a dark pill just above the car, clear of the resting
      // thumb. Traffic is drawn over it.
      if (passed < HINT_ROWS && !crashed()) {
        ctx.fillStyle = "rgba(18,20,28,0.8)";
        ctx.beginPath();
        ctx.roundRect(width / 2 - 130, carY - 74, 260, 52, 12);
        ctx.fill();
        ctx.textAlign = "center";
        ctx.font = "600 15px system-ui, sans-serif";
        ctx.fillStyle = "rgba(255,255,255,0.8)";
        ctx.fillText("Tap or slide to change lane", width / 2, carY - 52);
        ctx.fillStyle = "rgba(255,255,255,0.5)";
        ctx.fillText("Slide further for two lanes", width / 2, carY - 31);
      }

      // Chevrons in the free road before a crossover point the way across, one
      // in each lane and well clear of the dashed dividers. Drawn under the
      // traffic.
      ctx.strokeStyle = "rgba(255,255,255,0.5)";
      ctx.lineWidth = 4;
      for (const row of rows) {
        if (row.kind !== "cross") continue;
        const cy = row.y + (row.gap + blockH) / 2;
        const dir = row.from === 0 ? 1 : -1;
        for (let k = 0; k < 3; k++) {
          const cx = laneX(row.from) + dir * laneW * (0.2 + 0.8 * k);
          ctx.beginPath();
          ctx.moveTo(cx - dir * 8, cy - 14);
          ctx.lineTo(cx + dir * 8, cy);
          ctx.lineTo(cx - dir * 8, cy + 14);
          ctx.stroke();
        }
      }

      for (const row of rows) {
        ctx.fillStyle = row.color;
        for (let index = 0; index < LANES; index++) {
          if (!row.blocked[index] || (row === hit && index === hitLane)) continue;
          ctx.beginPath();
          ctx.roundRect(laneX(index) - carW / 2, row.y, carW, blockH, 8);
          ctx.fill();
        }
      }

      ctx.fillStyle = "#4cc2ff";
      ctx.beginPath();
      ctx.roundRect(carX - carW / 2, carY, carW, carH, 12);
      ctx.fill();
      ctx.fillStyle = "rgba(6,32,46,0.55)";
      ctx.beginPath();
      ctx.roundRect(carX - carW / 2 + 7, carY + 12, carW - 14, carH * 0.26, 6);
      ctx.fill();

      // The block that was hit: a white flash, then the game's pink with a white outline.
      if (hit) {
        ctx.fillStyle = since < FLASH_TIME ? "#ffffff" : "#ff6b8b";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(laneX(hitLane) - carW / 2, hit.y, carW, blockH, 8);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();

      if (shake > 0) {
        ctx.fillStyle = `rgba(255,107,139,${(0.3 * shake).toFixed(3)})`;
        ctx.fillRect(0, 0, width, height);
      }
    },

    peek: () => ({
      time,
      lane,
      carX,
      carY,
      carW,
      carH,
      blockH,
      rowGap,
      freeRun,
      laneXs: [laneX(0), laneX(1), laneX(2)],
      speed,
      window: 1 / rateAt(time),
      passed,
      touching: anchorX !== null,
      crashed: crashed(),
      ended,
      crashKind: hit ? hit.kind : null,
      hint: passed < HINT_ROWS && !crashed(),
      rows: rows.map((row) => ({ id: row.id, y: row.y, blocked: [...row.blocked], kind: row.kind, gap: row.gap, passed: row.passed })),
    }),
  };
}

export const laneDodger: GameDef = {
  id: "lane-dodger",
  name: "Lane Dodger",
  tagline: "Slide between lanes. It only gets faster.",
  color: "#ff6b8b",
  create: createLaneDodger,
  preview(player) {
    // Dodge the first rows with two short slides, then stop with a block
    // beside the car and a two-block row coming, the gap straight ahead.
    player.wait(2.35);
    player.down(180, 500);
    player.move(206, 500);
    player.up();
    player.wait(1);
    player.down(180, 500);
    player.move(154, 500);
    player.up();
    player.wait(2.5);
  },
};
