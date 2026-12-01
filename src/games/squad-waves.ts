import type { Choice, GameEnv, GameInstance } from "../shell/types";
import { drawBall, drawBox, drawGround, drawLabel, drawPanel, makeView } from "./perspective";

// Squad Rush, Waves: soldiers are deployed from the bottom and walk up the
// field. Multiplier gates turn one soldier into several. They cancel out
// against enemy soldiers and wear down the bases those come from. Enemies that
// reach the line damage it; destroying every base clears the wave.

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
  y: number;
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
  apply(): void;
}

const MAX_FRIENDS = 380;
const BASE_R = 32;
const GATE_H = 20;
const LINE_MAX = 10;

export function createWaves(env: GameEnv): GameInstance {
  const { width, height } = env;
  const lineY = height - Math.max(110, height * 0.15);
  const baseY = Math.max(128, height * 0.17);
  const view = makeView(width, lineY);

  const friends: Friend[] = [];
  const enemies: Enemy[] = [];
  const bases: Base[] = [];
  const gates: Gate[] = [];

  let wave = 1;
  let lineHp = LINE_MAX;
  let aimX = width / 2;
  let holding = false;
  let deployRate = 7;
  let deployDue = 0;
  let marchSpeed = 150;
  let gateWidth = 96;
  let siege = 1;
  let time = 0;
  let hurt = 0;
  /** A question is open; nothing moves until it is answered. */
  let waiting = false;

  function setUpWave(): void {
    const count = Math.min(1 + Math.floor((wave - 1) / 2), 3);
    const hp = Math.round(40 * Math.pow(1.5, wave - 1));
    for (let index = 0; index < count; index++) {
      bases.push({
        x: (width * (index + 1)) / (count + 1),
        y: baseY,
        hp,
        maxHp: hp,
        spawnIn: 1.2 + index * 0.5,
        sent: 0,
        flash: 0,
      });
    }

    // Gates sit between the line and the bases, on separate rows.
    const rows = Math.min(1 + Math.floor(wave / 2), 3);
    const top = baseY + 150;
    const bottom = lineY - 110;
    for (let row = 0; row < rows; row++) {
      const moving = wave >= 3 && Math.random() < 0.6;
      gates.push({
        bit: 1 << row,
        x: 12 + Math.random() * (width - gateWidth - 24),
        y: rows === 1 ? (top + bottom) / 2 : bottom - ((bottom - top) * row) / (rows - 1),
        w: gateWidth,
        factor: row > 0 && Math.random() < 0.4 ? 3 : 2,
        vx: moving ? (Math.random() < 0.5 ? -1 : 1) * (35 + wave * 3) : 0,
      });
    }
  }

  const upgrades: Upgrade[] = [
    {
      title: "Rapid deploy",
      detail: "Send soldiers out 25% faster.",
      apply: () => {
        deployRate *= 1.25;
      },
    },
    {
      title: "Quick march",
      detail: "Your soldiers move 15% faster.",
      apply: () => {
        marchSpeed *= 1.15;
      },
    },
    {
      title: "Wide gates",
      detail: "Multiplier gates are 25% wider.",
      apply: () => {
        gateWidth *= 1.25;
      },
    },
    {
      title: "Siege training",
      detail: "Each soldier does 1 more damage to bases.",
      apply: () => {
        siege += 1;
      },
    },
    {
      title: "Repair the line",
      detail: "Restore 4 line health.",
      apply: () => {
        lineHp = Math.min(LINE_MAX, lineHp + 4);
      },
    },
  ];

  function waveCleared(): void {
    waiting = true;
    env.buzz("heavy");
    env.setScore(wave);
    friends.length = 0;
    enemies.length = 0;
    gates.length = 0;
    const pool = [...upgrades];
    const offer: Upgrade[] = [];
    while (offer.length < 3) offer.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!);
    void env.choose(`Wave ${wave} cleared`, offer).then((index) => {
      offer[index]!.apply();
      // A cleared wave also patches the line up a little.
      lineHp = Math.min(LINE_MAX, lineHp + 1);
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
            friends.push({ x: aimX + (Math.random() - 0.5) * 10, y: lineY - 8, used: 0 });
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
          base.spawnIn = Math.max(0.22, 1.6 * Math.pow(0.95, wave - 1) * Math.pow(0.975, base.sent));
          const brute = wave >= 3 && Math.random() < Math.min(0.4, 0.1 + wave * 0.025);
          // Later waves, and bases left standing, send tougher soldiers.
          const tough = Math.floor(wave / 5) + Math.floor(base.sent / 40);
          enemies.push({
            x: Math.max(14, Math.min(width - 14, base.x + (Math.random() - 0.5) * 130)),
            y: base.y + BASE_R,
            r: brute ? 12 : 6,
            hp: brute ? 3 + wave * 2 + tough * 2 : 1 + tough,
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
            env.end();
            return;
          }
        }
      }

      // Soldiers march up, multiply at gates, trade with enemies, hit bases.
      const steerBelow = baseY + 170;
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
              x: Math.max(6, Math.min(width - 6, friend.x + (Math.random() - 0.5) * 30)),
              y: friend.y + Math.random() * 12,
              used: friend.used,
            });
          }
        }

        // Near the top, home in on the closest base.
        let target: Base | null = null;
        for (const base of bases) {
          if (!target || Math.abs(base.x - friend.x) < Math.abs(target.x - friend.x)) target = base;
        }
        if (target && friend.y < steerBelow) {
          const dx = target.x - friend.x;
          friend.x += Math.sign(dx) * Math.min(Math.abs(dx), 90 * dt);
        }

        let gone = friend.y < -10;
        for (let other = enemies.length - 1; other >= 0 && !gone; other--) {
          const enemy = enemies[other]!;
          if (Math.hypot(enemy.x - friend.x, enemy.y - friend.y) > enemy.r + 5) continue;
          gone = true;
          enemy.hp -= 1;
          if (enemy.hp <= 0) enemies.splice(other, 1);
        }
        if (!gone && target && Math.hypot(target.x - friend.x, target.y - friend.y) < BASE_R + 4) {
          gone = true;
          target.hp -= siege;
          target.flash = 0.08;
          if (target.hp <= 0) bases.splice(bases.indexOf(target), 1);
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
        items.push({
          y: base.y + BASE_R,
          draw() {
            const lit = base.flash > 0;
            const [cx, cy, s] = drawBox(ctx, view, base.x - BASE_R, base.y - BASE_R, BASE_R * 2, BASE_R * 2, 60, lit ? "#d2607a" : "#b8405c", lit ? "#ec8aa0" : "#d65a78");
            drawLabel(ctx, String(Math.max(0, base.hp)), cx, cy + 1, 20, s, "#fff", 700);
            const w = BASE_R * 2 * s;
            // The health bar floats above the back edge of the box's top.
            const back = base.y - BASE_R;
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
            const [cx, cy, s] = drawPanel(ctx, view, gate.x, gate.y + GATE_H / 2, gate.w, 46, "rgba(76,194,255,0.28)", "#4cc2ff");
            drawLabel(ctx, `×${gate.factor}`, cx, cy + 1, 22, s, "#f2f4f8");
          },
        });
      }

      for (const enemy of enemies) {
        items.push({
          y: enemy.y,
          draw() {
            drawBall(ctx, view, enemy.x, enemy.y, enemy.r, enemy.r > 6 ? "#f0567c" : "#ff6b8b");
            if (enemy.r > 6) {
              const s = view.scale(enemy.y);
              drawLabel(ctx, String(enemy.hp), view.x(enemy.x, enemy.y), view.y(enemy.y) - enemy.r * s * 0.85 + 1, 12, s, "#fff", 700);
            }
          },
        });
      }

      for (const friend of friends) {
        items.push({
          y: friend.y,
          draw() {
            drawBall(ctx, view, friend.x, friend.y, 4.5, "#4cc2ff", false);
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
      ctx.fillStyle = holding ? "#4cc2ff" : "#2f6f92";
      ctx.beginPath();
      ctx.roundRect(aimX - 16, lineY - 14, 32, 24, 7);
      ctx.fill();

      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font = "700 16px system-ui, sans-serif";
      ctx.fillText(`Wave ${wave}`, width / 2, 34);

      if (time < 6 && wave === 1) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillText("Hold and drag to send soldiers", width / 2, lineY + 50);
        ctx.fillText("through the gates.", width / 2, lineY + 70);
      }
      ctx.textBaseline = "alphabetic";
    },
  };
}
