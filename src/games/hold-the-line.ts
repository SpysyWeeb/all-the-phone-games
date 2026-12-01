import type { Choice, GameDef, GameEnv, GameInstance } from "../shell/types";
import { drawBall, drawBox, drawDiamond, drawGate, drawGround, drawLabel, makeView } from "./perspective.ts";

// Hold the Line: soldiers are deployed from the line at the bottom and march
// straight up the field. A soldier that walks through a multiplier gate
// becomes several. Soldiers and enemy soldiers cancel out when they meet, and
// soldiers that reach an enemy base wear it down. Enemies that reach the line
// damage it. Destroying every base clears the wave.
//
// Soldiers never steer: where the stream goes is entirely the player's aim.

interface Friend {
  x: number;
  y: number;
  /** Bit set of the gates this soldier (or the one it was copied from) has used. */
  used: number;
}

interface Enemy {
  x: number;
  y: number;
  r: number;
  hp: number;
  speed: number;
  /** Damage to the line if it gets there. */
  bite: number;
}

interface Base {
  x: number;
  hp: number;
  maxHp: number;
  spawnIn: number;
  /** Soldiers sent so far; they come faster as it grows. */
  sent: number;
  flash: number;
}

interface Gate {
  bit: number;
  x: number;
  y: number;
  w: number;
  factor: number;
  /** Sideways speed; 0 for a gate that stays put. */
  vx: number;
}

interface Upgrade extends Choice {
  /** False when taking it would do nothing right now. */
  useful(): boolean;
  apply(): void;
}

// Limits and sizes, in pixels.
const MAX_FRIENDS = 380;
const BASE_DEPTH = 56;
const GATE_H = 20;
const LINE_MAX = 10;

// Tuning.
const DEPLOY_RATE = 7;
const MARCH_SPEED = 150;
const GATE_WIDTH = 96;
/** Health shared out among a wave's bases; grows by WAVE_GROWTH each wave. */
const WAVE_HP = 150;
const WAVE_GROWTH = 1.28;
/** Seconds between soldiers from a lone base on wave 1. */
const SPAWN_EVERY = 1.7;
const LINE_REPAIR_PER_WAVE = 1;

/** What a test or a bot can see of a run. */
export interface HoldTheLineView {
  time: number;
  wave: number;
  lineHp: number;
  lineY: number;
  friends: number;
  bases: { x: number; halfWidth: number; hp: number }[];
  gates: { x: number; y: number; w: number; factor: number; vx: number }[];
  enemies: { x: number; y: number }[];
}

export function createHoldTheLine(env: GameEnv): GameInstance & { peek(): HoldTheLineView } {
  const { width, height } = env;
  const lineY = height - Math.max(110, height * 0.15);
  const baseY = Math.max(128, height * 0.17);
  const baseHalf = Math.min(46, width * 0.12);
  const view = makeView(width, lineY);

  const friends: Friend[] = [];
  const enemies: Enemy[] = [];
  const bases: Base[] = [];
  const gates: Gate[] = [];

  let wave = 1;
  let destroyed = 0;
  let lineHp = LINE_MAX;
  let aimX = width / 2;
  let holding = false;
  let deployRate = DEPLOY_RATE;
  let deployDue = 0;
  let marchSpeed = MARCH_SPEED;
  let gateWidth = Math.min(GATE_WIDTH, width * 0.3);
  let siege = 1;
  let time = 0;
  let hurt = 0;
  /** A question is open; nothing moves until it is answered. */
  let waiting = false;

  const maxGateWidth = Math.min(170, width * 0.45);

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
      bases.push({
        x: slot * (index + 0.5) + jitter,
        hp,
        maxHp: hp,
        spawnIn: 1.4 + index * 0.6,
        sent: 0,
        flash: 0,
      });
    }

    // Each gate stands in front of a base, so a stream sent through it goes
    // on to hit that base. Two gates in front of the same base can be chained.
    // From wave 4 some gates slide across the whole field instead.
    const rows = wave < 2 ? 1 : wave < 5 ? 2 : 3;
    const top = baseY + 150;
    const bottom = lineY - 110;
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
      });
    }
  }

  // Repeatable upgrades are worth a little less each time they are taken.
  const taken = new Map<string, number>();
  function fading(title: string, bonus: number): number {
    const times = taken.get(title) ?? 0;
    taken.set(title, times + 1);
    return bonus / (1 + 0.5 * times);
  }

  const upgrades: Upgrade[] = [
    {
      title: "Rapid deploy",
      detail: "Send soldiers out faster.",
      useful: () => true,
      apply() {
        deployRate *= 1 + fading(this.title, 0.25);
      },
    },
    {
      title: "Siege training",
      detail: "Soldiers do more damage to bases.",
      useful: () => true,
      apply() {
        siege *= 1 + fading(this.title, 0.35);
      },
    },
    {
      title: "Quick march",
      detail: "Your soldiers move 15% faster.",
      useful: () => marchSpeed < MARCH_SPEED * 1.8,
      apply() {
        marchSpeed *= 1.15;
      },
    },
    {
      title: "Wide gates",
      detail: "Multiplier gates are 20% wider.",
      useful: () => gateWidth < maxGateWidth,
      apply() {
        gateWidth = Math.min(maxGateWidth, gateWidth * 1.2);
      },
    },
    {
      title: "Repair the line",
      detail: "Restore 4 line health.",
      useful: () => lineHp <= LINE_MAX - 3,
      apply() {
        lineHp = Math.min(LINE_MAX, lineHp + 4);
      },
    },
  ];

  function waveCleared(): void {
    waiting = true;
    env.buzz("heavy");
    friends.length = 0;
    enemies.length = 0;
    gates.length = 0;
    const pool = upgrades.filter((upgrade) => upgrade.useful());
    const offer: Upgrade[] = [];
    while (offer.length < 3 && pool.length > 0) {
      offer.push(pool.splice(Math.floor(env.random() * pool.length), 1)[0]!);
    }
    void env.choose(`Wave ${wave} cleared`, offer).then((index) => {
      offer[index]!.apply();
      lineHp = Math.min(LINE_MAX, lineHp + LINE_REPAIR_PER_WAVE);
      wave += 1;
      setUpWave();
      waiting = false;
    });
  }

  function aim(x: number): void {
    aimX = Math.max(16, Math.min(width - 16, x));
  }

  setUpWave();

  return {
    peek: () => ({
      time,
      wave,
      lineHp,
      lineY,
      friends: friends.length,
      bases: bases.map(({ x, hp }) => ({ x, halfWidth: baseHalf, hp })),
      gates: gates.map(({ x, y, w, factor, vx }) => ({ x, y, w, factor, vx })),
      enemies: enemies.map(({ x, y }) => ({ x, y })),
    }),

    pointerDown(x) {
      holding = true;
      aim(x);
    },

    pointerMove(x) {
      if (holding) aim(x);
    },

    pointerUp() {
      holding = false;
    },

    update(dt) {
      if (waiting) return;
      time += dt;
      hurt = Math.max(0, hurt - dt);

      // Deploy while the finger is down.
      if (holding) {
        deployDue += deployRate * dt;
        while (deployDue >= 1) {
          deployDue -= 1;
          if (friends.length < MAX_FRIENDS) {
            friends.push({ x: aimX + (env.random() - 0.5) * 10, y: lineY - 8, used: 0 });
          }
        }
      } else {
        deployDue = 0;
      }

      for (const gate of gates) {
        gate.x += gate.vx * dt;
        if (gate.x < 8 || gate.x + gate.w > width - 8) {
          gate.vx = -gate.vx;
          gate.x = Math.max(8, Math.min(width - 8 - gate.w, gate.x));
        }
      }

      // Bases send soldiers, faster the longer they stand.
      for (const base of bases) {
        base.flash = Math.max(0, base.flash - dt);
        base.spawnIn -= dt;
        if (base.spawnIn <= 0) {
          base.sent += 1;
          // With more bases each sends a little less often.
          // The first wave is slower still, to leave time to find the aim.
          const pace = SPAWN_EVERY * (wave === 1 ? 1.5 : Math.pow(0.95, wave - 1)) * Math.sqrt(bases.length);
          base.spawnIn = Math.max(0.25, pace * Math.pow(0.975, base.sent));
          const brute = wave >= 3 && env.random() < Math.min(0.35, 0.08 + wave * 0.025);
          // Later waves, and bases left standing, send tougher soldiers.
          const tough = Math.floor(wave / 6) + Math.floor(base.sent / 40);
          enemies.push({
            x: Math.max(14, Math.min(width - 14, base.x + (env.random() - 0.5) * baseHalf * 2.6)),
            y: baseY + BASE_DEPTH / 2,
            r: brute ? 12 : 6,
            hp: brute ? 3 + wave + tough * 2 : 1 + tough,
            speed: brute ? 32 : 46,
            bite: brute ? 3 : 1,
          });
        }
      }

      // Enemies walk at the line.
      for (let index = enemies.length - 1; index >= 0; index--) {
        const enemy = enemies[index]!;
        enemy.y += enemy.speed * dt;
        if (enemy.y >= lineY) {
          enemies.splice(index, 1);
          lineHp -= enemy.bite;
          hurt = 0.25;
          env.buzz("light");
          if (lineHp <= 0) {
            lineHp = 0;
            env.setNote(`Reached wave ${wave}`);
            env.end();
            return;
          }
        }
      }

      // Soldiers march straight up, multiply at gates, trade with enemies and
      // hit a base if their column leads to one.
      for (let index = friends.length - 1; index >= 0; index--) {
        const friend = friends[index]!;
        const before = friend.y;
        friend.y -= marchSpeed * dt;

        for (const gate of gates) {
          const mid = gate.y + GATE_H / 2;
          if (friend.used & gate.bit || before < mid || friend.y >= mid) continue;
          if (friend.x < gate.x || friend.x > gate.x + gate.w) continue;
          friend.used |= gate.bit;
          for (let copy = 1; copy < gate.factor && friends.length < MAX_FRIENDS; copy++) {
            friends.push({
              x: Math.max(6, Math.min(width - 6, friend.x + (env.random() - 0.5) * 30)),
              y: friend.y + env.random() * 12,
              used: friend.used,
            });
          }
        }

        let gone = friend.y < -10;
        for (let other = enemies.length - 1; other >= 0 && !gone; other--) {
          const enemy = enemies[other]!;
          if (Math.hypot(enemy.x - friend.x, enemy.y - friend.y) > enemy.r + 5) continue;
          gone = true;
          enemy.hp -= 1;
          if (enemy.hp <= 0) enemies.splice(other, 1);
        }
        if (!gone && friend.y <= baseY + BASE_DEPTH / 2) {
          const base = bases.find((candidate) => Math.abs(candidate.x - friend.x) <= baseHalf + 4);
          if (base) {
            gone = true;
            base.hp -= siege;
            base.flash = 0.08;
            if (base.hp <= 0) {
              bases.splice(bases.indexOf(base), 1);
              destroyed += 1;
              env.setScore(destroyed);
              env.buzz("light");
            }
          }
        }
        if (gone) friends.splice(index, 1);
      }

      if (bases.length === 0) waveCleared();
    },

    render(ctx) {
      drawGround(ctx, view, width, height, lineY);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // Everything is drawn far to near so closer things overlap further ones.
      type Item = { y: number; draw(): void };
      const items: Item[] = [];

      for (const base of bases) {
        const back = baseY - BASE_DEPTH / 2;
        items.push({
          y: baseY + BASE_DEPTH / 2,
          draw() {
            const lit = base.flash > 0;
            const [cx, cy, s] = drawBox(ctx, view, base.x - baseHalf, back, baseHalf * 2, BASE_DEPTH, 60, lit ? "#d2607a" : "#b8405c", lit ? "#ec8aa0" : "#d65a78");
            drawLabel(ctx, String(Math.max(0, Math.ceil(base.hp))), cx, cy + 1, 20, s, "#fff", 700);
            // The health bar floats above the back edge of the box's top.
            const w = baseHalf * 2 * s;
            const barY = view.y(back) - 60 * view.scale(back) - 12 * s;
            ctx.fillStyle = "rgba(255,255,255,0.15)";
            ctx.fillRect(cx - w / 2, barY, w, 6 * s);
            ctx.fillStyle = "#ffd166";
            ctx.fillRect(cx - w / 2, barY, w * Math.max(0, base.hp / base.maxHp), 6 * s);
          },
        });
      }

      for (const gate of gates) {
        items.push({
          y: gate.y + GATE_H / 2,
          draw() {
            const [cx, cy, s] = drawGate(ctx, view, gate.x, gate.y + GATE_H / 2, gate.w, 62, "rgba(40,110,150,0.92)", "#4cc2ff");
            drawLabel(ctx, `×${gate.factor}`, cx, cy + 1, 22, s, "#f2f4f8");
          },
        });
      }

      for (const enemy of enemies) {
        items.push({
          y: enemy.y,
          draw() {
            const brute = enemy.r > 6;
            const [cx, cy, s] = drawDiamond(ctx, view, enemy.x, enemy.y, enemy.r, brute ? "#f0567c" : "#ff6b8b", 3.2);
            if (brute) drawLabel(ctx, String(enemy.hp), cx, cy + 1, 12, s, "#fff", 700);
          },
        });
      }

      for (const friend of friends) {
        items.push({
          y: friend.y,
          draw() {
            drawBall(ctx, view, friend.x, friend.y, 4.5, "#4cc2ff", false, 2.8);
          },
        });
      }

      items.sort((a, b) => a.y - b.y);
      for (const item of items) item.draw();

      // The line being defended, with its health, and the deploy point on it.
      ctx.fillStyle = hurt > 0 ? "#ff6b8b" : "rgba(255,255,255,0.3)";
      ctx.fillRect(0, lineY, width, 3);
      const pip = Math.min(22, (width - 40) / LINE_MAX - 4);
      for (let index = 0; index < LINE_MAX; index++) {
        ctx.fillStyle = index < lineHp ? "#7ee787" : "rgba(255,255,255,0.12)";
        ctx.fillRect(20 + index * (pip + 4), lineY + 14, pip, 6);
      }
      ctx.fillStyle = "rgba(255,255,255,0.6)";
      ctx.font = "700 13px system-ui, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(`Line ${lineHp}/${LINE_MAX}`, width - 20, lineY + 17);
      ctx.textAlign = "center";

      ctx.fillStyle = holding ? "#4cc2ff" : "#2f6f92";
      ctx.beginPath();
      ctx.roundRect(aimX - 16, lineY - 14, 32, 24, 7);
      ctx.fill();

      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font = "700 16px system-ui, sans-serif";
      ctx.fillText(`Wave ${wave}`, width / 2, 34);

      if (time < 7 && wave === 1) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillText("Hold and drag to send soldiers", width / 2, lineY + 50);
        ctx.fillText("through a gate and into the base.", width / 2, lineY + 70);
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
    // Hold under the first gate long enough for the stream to reach the base.
    player.down(player.width / 2, player.height - 100);
    player.wait(7.6);
  },
};
