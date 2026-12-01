import type { GameDef, GameEnv, GameInstance } from "../shell/types";

// Stack Tower: a block slides from side to side above the tower. A tap drops
// it. Whatever hangs over the edge of the block below is cut off and falls,
// so the tower narrows. A drop within a few pixels of the block below is
// "perfect": it snaps into place and keeps the full width, and from the
// second perfect in a row each perfect also wins back a little width. Missing
// the tower completely ends the run. The score is the number of blocks
// stacked. Each block slides a little faster than the last.
//
// There is no randomness: the same taps always give the same run.

interface Block {
  x: number;
  w: number;
  hue: number;
  /** Built once, so drawing makes no new strings. */
  color: string;
}

interface Scrap {
  x: number;
  y: number;
  w: number;
  vy: number;
  color: string;
}

// Layout, in CSS pixels.
const BLOCK_H = 34;
/** Gap between the bottom of the screen and the bottom of the tower. */
const GROUND_GAP = 90;
const BASE_FRACTION = 0.6;
const BASE_MAX = 260;

// Speed in px/s, set from the score at each landing. Blocks 0-39 follow the
// original curve (170, then +9 per block up to 520). After that it keeps
// creeping up, so a strong run that keeps winning width back still ends.
const SPEED_START = 170;
const SPEED_STEP = 9;
const SPEED_CAP = 520;
const LATE_FROM = 39;
const SPEED_LATE = 1.5;
const SPEED_MAX = 900;

// Perfect drops. The window is PERFECT px each side up to 520 px/s; above
// that it widens with speed so it stays as long in time (PERFECT_TIME, about
// 9.6 ms). It is never more than a quarter of the block's width.
const PERFECT = 5;
const PERFECT_TIME = PERFECT / SPEED_CAP;
const PERFECT_WIDTH_FRACTION = 0.25;
/**
 * Below 60 fps the block jumps further each frame, so the window widens by
 * half of the extra travel per frame. At 60 fps and above nothing changes.
 */
const REFERENCE_FRAME = 1 / 60;
/** A drop that leaves less overlap than this is a total miss. */
const MIN_OVERLAP = 2;

// Regrowth: from the GROW_FROM-th perfect in a row, every perfect widens the
// block by GROW_FRACTION of the base width, up to the base width and never
// outside the base's column.
const GROW_FROM = 2;
const GROW_FRACTION = 0.08;

/** Seconds the missed block is seen falling before the run ends. */
const END_DELAY = 0.6;
/** Seconds the "Perfect" label shows; it fades over the last LABEL_FADE. */
const LABEL_TIME = 0.8;
const LABEL_FADE = 0.3;

// Limits. At most about 17 rows fit on a tall phone screen.
const KEEP = 40;
const MAX_SCRAPS = 8;

// Motion and look.
const GRAVITY = 1800;
/** The top of the tower eases towards this fraction of the screen height. */
const CAMERA_FOCUS = 0.45;
const CAMERA_RATE = 6;
const FLASH_FADE = 3;
const FLASH_ALPHA = 0.6;
const HUE_START = 200;
const HUE_STEP = 14;
const BLOCK_LIGHT = 58;
/** Cut pieces are a little darker than blocks, so they read as cut off. */
const SCRAP_LIGHT = 50;
const BG = "#12141c";

// Game-over notes. Measured in system-ui 16px: the tip is 258 px, so it stays on
// one line down to 320 px wide (272 px free); the longest other note,
// "12 perfects · 2 in a row grow the block", is 288 px (312 px free at 360).
const TIP = "2 perfects in a row grow the block";

/** What a test or a bot can see of a run. Every field is a copy. */
export interface StackTowerView {
  score: number;
  top: { x: number; w: number };
  below: { x: number; w: number } | null;
  mover: { x: number; w: number; dir: number; armed: boolean; visible: boolean };
  speed: number;
  /** Perfect tolerance in px right now, including the low-fps term and the width cap. */
  tolerance: number;
  baseX: number;
  baseW: number;
  streak: number;
  bestStreak: number;
  perfects: number;
  regrows: number;
  /** Blocks held in memory. */
  kept: number;
  scraps: number;
  camera: number;
  /** Tower rows drawn by the last render. */
  drawn: number;
  /** Seconds of the "Perfect" label left. */
  label: number;
  /** Seconds of the miss hold left; 0 when not ending. */
  ending: number;
  over: boolean;
}

function speedFor(score: number): number {
  const early = Math.min(SPEED_START + SPEED_STEP * score, SPEED_CAP);
  return Math.min(SPEED_MAX, early + SPEED_LATE * Math.max(0, score - LATE_FROM));
}

function hsl(hue: number, light: number): string {
  return `hsl(${hue} 70% ${light}%)`;
}

export function createStackTower(env: GameEnv): GameInstance & { peek(): StackTowerView } {
  const { width, height } = env;
  const baseW = Math.min(width * BASE_FRACTION, BASE_MAX);
  const baseX = (width - baseW) / 2;
  // Only the last KEEP blocks are kept; row n of the tower is at index
  // n - (score + 1 - tower.length).
  const tower: Block[] = [{ x: baseX, w: baseW, hue: HUE_START, color: hsl(HUE_START, BLOCK_LIGHT) }];
  const scraps: Scrap[] = [];

  let score = 0;
  // The first block comes in from the right; the side alternates after every landing.
  let fromLeft = false;
  let dir = -1;
  let speed = speedFor(0);
  let mover = spawn();
  let moverVisible = true;
  // A tap does nothing until the new block has reached the tower, so an
  // early tap or a double tap cannot throw a block that was never on screen.
  let armed = false;
  let camera = 0;
  let flash = 0;
  let label = 0;
  let labelText = "";
  let streak = 0;
  let bestStreak = 0;
  let perfects = 0;
  let regrows = 0;
  let ending = 0;
  let over = false;
  let lastDt = REFERENCE_FRAME;
  let drawn = 0;
  // The shell calls update before every render while the run is live. A
  // render with no update since the last one is the still picture behind the
  // pause (or size-change) screen, which leaves out the passing "Perfect"
  // label so it does not show through that screen's text.
  let live = false;

  function top(): Block {
    return tower[tower.length - 1]!;
  }

  function spawn(): Block {
    const t = top();
    dir = fromLeft ? 1 : -1;
    const hue = (t.hue + HUE_STEP) % 360;
    return { x: fromLeft ? -t.w : width, w: t.w, hue, color: hsl(hue, BLOCK_LIGHT) };
  }

  // y of the top edge of tower row n, before the camera scroll.
  function rowY(n: number): number {
    return height - GROUND_GAP - (n + 1) * BLOCK_H;
  }

  function tolerance(): number {
    const atSpeed = Math.max(PERFECT, speed * PERFECT_TIME);
    const lowFps = 0.5 * speed * Math.max(0, lastDt - REFERENCE_FRAME);
    return Math.min(atSpeed + lowFps, PERFECT_WIDTH_FRACTION * top().w);
  }

  // The game-over line. The counts it reads are final at the miss.
  function note(): string {
    if (perfects === 0) return TIP;
    const count = perfects === 1 ? "1 perfect" : `${perfects} perfects`;
    if (bestStreak < GROW_FROM) return `${count} · 2 in a row grow the block`;
    return `${count} · best streak ${bestStreak}`;
  }

  function drop(): void {
    if (over || ending > 0 || !armed) return;
    const t = top();
    let x = mover.x;
    let w = mover.w;
    const offset = x - t.x;

    if (Math.abs(offset) <= tolerance()) {
      x = t.x;
      streak += 1;
      perfects += 1;
      bestStreak = Math.max(bestStreak, streak);
      flash = 1;
      if (streak >= GROW_FROM && w < baseW) {
        // Grow about the centre, but stay inside the base's column.
        const grown = Math.min(baseW, w + GROW_FRACTION * baseW);
        x = Math.max(baseX, Math.min(baseX + baseW - grown, x - (grown - w) / 2));
        w = grown;
        regrows += 1;
      }
      labelText = streak >= 2 ? `Perfect ×${streak}` : "Perfect";
      label = LABEL_TIME;
      env.buzz("light");
    } else {
      streak = 0;
      const left = Math.max(x, t.x);
      const right = Math.min(x + w, t.x + t.w);
      if (right - left < MIN_OVERLAP) {
        // A total miss: the whole block falls, and update() ends the run
        // once it has been seen falling.
        scraps.push({ x, y: rowY(score + 1), w, vy: 0, color: mover.color });
        moverVisible = false;
        ending = END_DELAY;
        label = 0;
        return;
      }
      // The part hanging over the edge falls away.
      const cutX = offset > 0 ? right : x;
      scraps.push({ x: cutX, y: rowY(score + 1), w: w - (right - left), vy: 0, color: hsl(mover.hue, SCRAP_LIGHT) });
      if (scraps.length > MAX_SCRAPS) scraps.shift();
      x = left;
      w = right - left;
    }

    tower.push({ x, w, hue: mover.hue, color: mover.color });
    if (tower.length > KEEP) tower.shift();
    score += 1;
    env.setScore(score);
    speed = speedFor(score);
    fromLeft = !fromLeft;
    mover = spawn();
    armed = false;
  }

  return {
    pointerDown: drop,

    peek() {
      const t = top();
      const b = tower.length > 1 ? tower[tower.length - 2]! : null;
      return {
        score,
        top: { x: t.x, w: t.w },
        below: b ? { x: b.x, w: b.w } : null,
        mover: { x: mover.x, w: mover.w, dir, armed, visible: moverVisible },
        speed,
        tolerance: tolerance(),
        baseX,
        baseW,
        streak,
        bestStreak,
        perfects,
        regrows,
        kept: tower.length,
        scraps: scraps.length,
        camera,
        drawn,
        label,
        ending,
        over,
      };
    },

    update(dt) {
      live = true;
      if (over) return;
      lastDt = dt;
      if (ending > 0) {
        ending -= dt;
        if (ending <= 0) {
          // The only place the run ends. The note is set here, not at the
          // miss, because the pause screen shows it and can open mid-hold.
          ending = 0;
          over = true;
          env.setNote(note());
          env.end();
          return;
        }
      } else {
        mover.x += dir * speed * dt;
        if (mover.x <= -mover.w * 0.5 && dir < 0) dir = 1;
        if (mover.x + mover.w >= width + mover.w * 0.5 && dir > 0) dir = -1;
        // Armed once the leading edge has passed the near edge of the top
        // block. An "overlaps now" test would let a thin, fast block jump
        // over the tower between frames and never arm.
        if (!armed) {
          const t = top();
          armed = fromLeft ? mover.x + mover.w > t.x : mover.x < t.x + t.w;
        }
      }

      // Keep the top of the tower around the middle of the screen.
      const target = Math.max(0, height * CAMERA_FOCUS - rowY(score + 1));
      camera += (target - camera) * Math.min(1, dt * CAMERA_RATE);

      for (const scrap of scraps) {
        scrap.vy += GRAVITY * dt;
        scrap.y += scrap.vy * dt;
      }
      // Scraps are pushed in the order they fall, so the front one leaves first.
      while (scraps.length > 0 && scraps[0]!.y + camera > height) scraps.shift();
      flash = Math.max(0, flash - dt * FLASH_FADE);
      label = Math.max(0, label - dt);
    },

    render(ctx) {
      const still = !live;
      live = false;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, width, height);

      // Rows below the screen are skipped: row n is below it when n < (camera - GROUND_GAP) / BLOCK_H - 1.
      const offset = score + 1 - tower.length; // row number of tower[0]
      const firstRow = Math.max(offset, Math.floor((camera - GROUND_GAP) / BLOCK_H) - 1);
      drawn = 0;
      for (let n = firstRow; n <= score; n++) {
        const block = tower[n - offset]!;
        ctx.fillStyle = block.color;
        ctx.fillRect(block.x, rowY(n) + camera, block.w, BLOCK_H - 2);
        drawn++;
      }

      if (flash > 0) {
        const t = top();
        ctx.fillStyle = `rgba(255,255,255,${(flash * FLASH_ALPHA).toFixed(2)})`;
        ctx.fillRect(t.x, rowY(score) + camera, t.w, BLOCK_H - 2);
      }

      for (const scrap of scraps) {
        ctx.fillStyle = scrap.color;
        ctx.fillRect(scrap.x, scrap.y + camera, scrap.w, BLOCK_H - 2);
      }

      if (moverVisible) {
        ctx.fillStyle = mover.color;
        ctx.fillRect(mover.x, rowY(score + 1) + camera, mover.w, BLOCK_H - 2);
      }

      // "Perfect" just above the moving block's lane, over the top block's centre.
      if (label > 0 && ending === 0 && !over && !still) {
        const t = top();
        ctx.fillStyle = `rgba(255,255,255,${(0.9 * Math.min(1, label / LABEL_FADE)).toFixed(2)})`;
        ctx.font = "700 18px system-ui, sans-serif";
        ctx.textAlign = "center";
        const cx = Math.max(70, Math.min(width - 70, t.x + t.w / 2));
        ctx.fillText(labelText, cx, rowY(score + 1) + camera - 14);
      }

      if (score === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.font = "600 16px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Tap to drop", width / 2, height - 40);
      }
    },
  };
}

export const stackTower: GameDef = {
  id: "stack-tower",
  name: "Stack Tower",
  tagline: "Tap to drop. Miss the edge and it shrinks.",
  color: "#4cc2ff",
  create: createStackTower,
  preview(player) {
    // Nine drops timed to land, some a little off so that pieces get cut,
    // then a moment more so the next block is seen sliding in.
    for (const wait of [1.7, 1.667, 1.45, 1.417, 1.317, 1.35, 1.183, 1.183, 1.083]) {
      player.wait(wait);
      player.down(player.width / 2, player.height / 2);
      player.up();
    }
    player.wait(0.5);
  },
};
