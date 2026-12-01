import type { GameEnv, GameInstance } from "../shell/types";
import { drawBall, drawBox, drawGround, drawLabel, drawPanel, makeView } from "./perspective";

// Squad Rush, Endless: a squad whose soldiers each fire their own weapon.
// Enemies walk at it, gates add or remove soldiers, and obstacles hold
// upgrades that are won by destroying them before they arrive.

type FoeKind = "grunt" | "brute" | "boss";

interface Foe {
  kind: FoeKind;
  x: number;
  y: number;
  r: number;
  hp: number;
  maxHp: number;
  speed: number;
  /** Soldiers lost if this foe reaches or passes the squad. */
  bite: number;
  points: number;
  flash: number;
}

interface Bullet {
  x: number;
  y: number;
  damage: number;
  /** How many more targets this bullet can pass through. */
  pierce: number;
  hit: object[];
}

interface GateSide {
  label: string;
  good: boolean;
  amount: number;
}

interface Gate {
  y: number;
  sides: [GateSide, GateSide];
}

interface Upgrade {
  label: string;
  apply(): void;
}

/** A block that holds an upgrade. It hurts the squad if it arrives intact. */
interface Obstacle {
  x: number;
  w: number;
  y: number;
  hp: number;
  maxHp: number;
  flash: number;
  upgrade: Upgrade;
}

const MAX_UNITS = 250;
const MAX_SHOWN = 40;
const MAX_SHOOTERS = 30;
const BULLET_SPEED = 720;
const GATE_H = 44;
const GATE_SPEED = 130;
const BLOCK_H = 56;
const BLOCK_SPEED = 58;

export function createEndless(env: GameEnv): GameInstance {
  const { width, height } = env;
  const squadY = height - Math.max(120, height * 0.17);
  const view = makeView(width, squadY);

  const foes: Foe[] = [];
  const bullets: Bullet[] = [];
  const gates: Gate[] = [];
  const blocks: Obstacle[] = [];

  let units = 5;
  let squadX = width / 2;
  /** Shots per soldier per second. */
  let fireRate = 3.2;
  let damage = 1;
  let pierce = 0;
  let foeSpeed = 1;

  let time = 0;
  let fireDue = 0;
  let nextShooter = 0;
  let spawnIn = 1.2;
  let gateIn = 3.5;
  let blockIn = 7;
  let bossIn = 26;
  let bosses = 0;
  let score = 0;
  let scroll = 0;
  let dragX: number | null = null;
  let hurt = 0;
  let toast = "";
  let toastFor = 0;

  function formationRadius(): number {
    return 6 + 5.2 * Math.sqrt(Math.min(units, MAX_SHOWN));
  }

  /** Where soldier number `index` stands, relative to the squad's centre. */
  function post(index: number): [number, number] {
    const radius = 5.2 * Math.sqrt(index);
    const angle = index * 2.4;
    return [Math.cos(angle) * radius, Math.sin(angle) * radius];
  }

  /** Difficulty step, rising steadily with time. */
  function level(): number {
    return time / 14;
  }

  function addFoe(kind: FoeKind, x: number, y: number, hp: number): Foe {
    const shape = {
      grunt: { r: 13, speed: 62, bite: 1, points: 1 },
      brute: { r: 21, speed: 44, bite: 4, points: 3 },
      boss: { r: 46, speed: 20, bite: MAX_UNITS, points: 25 },
    }[kind];
    const foe: Foe = { kind, x, y, hp, maxHp: hp, flash: 0, ...shape };
    foes.push(foe);
    return foe;
  }

  function soldier(x: number, y: number): void {
    const hp = 2 * Math.pow(1.34, level());
    const brute = level() >= 1 && Math.random() < 0.16;
    const foe = addFoe(brute ? "brute" : "grunt", x, y, brute ? hp * 5 : hp);
    // Hits harder as the run goes on.
    foe.bite += Math.floor(level() / 3) * (brute ? 2 : 1);
  }

  function addGate(): void {
    const step = 1 + Math.floor(level() / 2);
    const best: GateSide = { label: "", good: true, amount: step + 1 + Math.floor(Math.random() * 3) };
    const other: GateSide =
      Math.random() < 0.45
        ? { label: "", good: false, amount: -(1 + step + Math.floor(Math.random() * step)) }
        : { label: "", good: true, amount: 1 };
    for (const side of [best, other]) side.label = side.amount > 0 ? `+${side.amount}` : `−${-side.amount}`;
    gates.push({ y: -GATE_H, sides: Math.random() < 0.5 ? [best, other] : [other, best] });
  }

  const upgrades: Upgrade[] = [
    {
      label: "Rapid fire",
      apply: () => {
        fireRate *= 1.15;
      },
    },
    {
      label: "Heavy rounds",
      apply: () => {
        damage *= 1.2;
      },
    },
    {
      label: "Piercing shots",
      apply: () => {
        pierce += 1;
      },
    },
    {
      label: "Reinforcements",
      apply: () => {
        units = Math.min(MAX_UNITS, units + Math.max(4, Math.round(units / 5)));
      },
    },
    {
      label: "Slow field",
      apply: () => {
        foeSpeed *= 0.9;
      },
    },
  ];

  function addBlock(): void {
    // One half of the lane: stand in front of it to shoot it, or step aside
    // and give the upgrade up.
    const w = width / 2 - 20;
    const hp = 40 * Math.pow(1.4, level());
    blocks.push({
      x: Math.random() < 0.5 ? 10 : width / 2 + 10,
      w,
      y: -BLOCK_H,
      hp,
      maxHp: hp,
      flash: 0,
      upgrade: upgrades[Math.floor(Math.random() * upgrades.length)]!,
    });
  }

  function say(text: string): void {
    toast = text;
    toastFor = 1.6;
  }

  function addScore(points: number): void {
    score += points;
    env.setScore(score);
  }

  function loseUnits(count: number): void {
    units -= count;
    hurt = 0.25;
    env.buzz("light");
    if (units <= 0) {
      units = 0;
      env.end();
    }
  }

  return {
    pointerDown(x) {
      dragX = x;
    },

    pointerMove(x) {
      if (dragX === null) return;
      const reach = formationRadius();
      squadX = Math.max(reach, Math.min(width - reach, squadX + (x - dragX)));
      dragX = x;
    },

    pointerUp() {
      dragX = null;
    },

    update(dt) {
      time += dt;
      scroll = (scroll + GATE_SPEED * dt) % 80;
      hurt = Math.max(0, hurt - dt);
      toastFor = Math.max(0, toastFor - dt);
      const reach = formationRadius();

      // Every soldier fires in turn from where it stands. Past the number
      // that can be drawn, the rest add their damage to those shots.
      const shooters = Math.min(units, MAX_SHOOTERS);
      fireDue += fireRate * shooters * dt;
      while (fireDue >= 1 && shooters > 0) {
        fireDue -= 1;
        const [dx, dy] = post(nextShooter++ % shooters);
        bullets.push({
          x: squadX + dx,
          y: squadY + dy - 6,
          damage: (damage * units) / shooters,
          pierce,
          hit: [],
        });
      }

      // Spawning.
      const boss = foes.some((foe) => foe.kind === "boss");
      spawnIn -= dt;
      if (spawnIn <= 0) {
        // Fewer soldiers while a boss is on the field.
        spawnIn = Math.max(0.75, 1.5 - level() * 0.05) * (boss ? 1.8 : 1);
        const count = Math.min(6, 1 + Math.floor(Math.random() * (2 + level() * 0.4)));
        for (let index = 0; index < count; index++) {
          soldier(24 + Math.random() * (width - 48), -20 - Math.random() * 60);
        }
      }
      if (!boss) {
        bossIn -= dt;
        if (bossIn <= 0) {
          bosses += 1;
          bossIn = Infinity;
          addFoe("boss", width / 2, -50, 120 * Math.pow(2.1, bosses - 1));
        }
      }
      gateIn -= dt;
      if (gateIn <= 0) {
        gateIn = 8;
        addGate();
      }
      blockIn -= dt;
      if (blockIn <= 0) {
        blockIn = 15;
        addBlock();
      }

      // Gates take effect when they reach the squad.
      for (let index = gates.length - 1; index >= 0; index--) {
        const gate = gates[index]!;
        gate.y += GATE_SPEED * dt;
        if (gate.y + GATE_H >= squadY - reach) {
          const side = gate.sides[squadX < width / 2 ? 0 : 1];
          gates.splice(index, 1);
          if (side.amount < 0) {
            loseUnits(-side.amount);
            if (units <= 0) return;
          } else {
            units = Math.min(MAX_UNITS, units + side.amount);
            env.buzz("light");
          }
        }
      }

      // Obstacles: destroyed in time they give their upgrade; otherwise they
      // plough into the squad if it is standing in their half.
      for (let index = blocks.length - 1; index >= 0; index--) {
        const block = blocks[index]!;
        block.flash = Math.max(0, block.flash - dt);
        if (block.hp <= 0) {
          blocks.splice(index, 1);
          block.upgrade.apply();
          say(`${block.upgrade.label}!`);
          addScore(5);
          env.buzz("heavy");
          continue;
        }
        block.y += BLOCK_SPEED * dt;
        if (block.y + BLOCK_H >= squadY - reach) {
          blocks.splice(index, 1);
          if (squadX > block.x - reach && squadX < block.x + block.w + reach) {
            loseUnits(Math.max(3, Math.ceil(units * 0.3)));
            if (units <= 0) return;
          }
        }
      }

      // Bullets.
      for (let index = bullets.length - 1; index >= 0; index--) {
        const bullet = bullets[index]!;
        bullet.y -= BULLET_SPEED * dt;
        let spent = bullet.y < -10;
        const strike = (target: { hp: number; flash: number }) => {
          target.hp -= bullet.damage;
          target.flash = 0.08;
          bullet.hit.push(target);
          if (bullet.pierce <= 0) spent = true;
          bullet.pierce -= 1;
        };
        for (const block of blocks) {
          if (spent) break;
          if (block.hp <= 0 || bullet.hit.includes(block)) continue;
          if (bullet.x < block.x || bullet.x > block.x + block.w) continue;
          if (bullet.y < block.y || bullet.y > block.y + BLOCK_H) continue;
          strike(block);
        }
        for (const foe of foes) {
          if (spent) break;
          if (foe.hp <= 0 || bullet.hit.includes(foe)) continue;
          if (Math.hypot(foe.x - bullet.x, foe.y - bullet.y) > foe.r + 4) continue;
          strike(foe);
        }
        if (spent) bullets.splice(index, 1);
      }

      // Foes: die, advance, and cost soldiers on contact or when they get past.
      for (let index = foes.length - 1; index >= 0; index--) {
        const foe = foes[index]!;
        if (foe.hp <= 0) {
          foes.splice(index, 1);
          addScore(foe.points);
          if (foe.kind === "boss") {
            env.buzz("heavy");
            say("Boss down!");
            bossIn = 26;
          }
          continue;
        }
        foe.flash = Math.max(0, foe.flash - dt);
        foe.y += foe.speed * foeSpeed * dt;

        const touching = Math.hypot(foe.x - squadX, foe.y - squadY) < foe.r + reach;
        if (touching || foe.y - foe.r > squadY + reach) {
          foes.splice(index, 1);
          loseUnits(foe.kind === "boss" ? units : foe.bite);
          if (units <= 0) return;
        }
      }
    },

    render(ctx) {
      drawGround(ctx, view, width, height, squadY, scroll);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      // Everything is drawn far to near so closer things overlap further ones.
      type Item = { y: number; draw(): void };
      const items: Item[] = [];

      for (const gate of gates) {
        items.push({
          y: gate.y + GATE_H,
          draw() {
            gate.sides.forEach((side, index) => {
              const x = index === 0 ? 8 : width / 2 + 4;
              const [cx, cy, s] = drawPanel(
                ctx,
                view,
                x,
                gate.y + GATE_H,
                width / 2 - 12,
                64,
                side.good ? "rgba(76,194,255,0.3)" : "rgba(255,107,139,0.3)",
                side.good ? "#4cc2ff" : "#ff6b8b",
              );
              drawLabel(ctx, side.label, cx, cy + 1, 24, s, "#f2f4f8");
            });
          },
        });
      }

      for (const block of blocks) {
        items.push({
          y: block.y + BLOCK_H,
          draw() {
            const lit = block.flash > 0;
            const [cx, cy, s] = drawBox(ctx, view, block.x, block.y, block.w, BLOCK_H, 58, lit ? "#b08a2c" : "#8a6a1f", lit ? "#dcb24a" : "#b88f2e");
            drawLabel(ctx, block.upgrade.label, cx, cy - 10 * s, 15, s, "#fff");
            drawLabel(ctx, String(Math.ceil(block.hp)), cx, cy + 12 * s, 14, s, "#ffd166", 700);
          },
        });
      }

      for (const foe of foes) {
        items.push({
          y: foe.y,
          draw() {
            const fill = foe.flash > 0 ? "#ffd0da" : foe.kind === "boss" ? "#d9365e" : foe.kind === "brute" ? "#f0567c" : "#ff6b8b";
            drawBall(ctx, view, foe.x, foe.y, foe.r, fill);
            const s = view.scale(foe.y);
            const cx = view.x(foe.x, foe.y);
            const cy = view.y(foe.y) - foe.r * s * 0.85;
            if (foe.kind !== "grunt") {
              drawLabel(ctx, String(Math.ceil(foe.hp)), cx, cy + 1, foe.kind === "brute" ? 13 : 17, s, "#fff", 700);
            }
            if (foe.kind === "boss") {
              const w = foe.r * 2 * s;
              const barY = cy - foe.r * s - 10 * s;
              ctx.fillStyle = "rgba(255,255,255,0.15)";
              ctx.fillRect(cx - w / 2, barY, w, 5 * s);
              ctx.fillStyle = "#ffd166";
              ctx.fillRect(cx - w / 2, barY, w * Math.max(0, foe.hp / foe.maxHp), 5 * s);
            }
          },
        });
      }

      items.sort((a, b) => a.y - b.y);
      for (const item of items) item.draw();

      // Shots fly a little above the ground.
      ctx.strokeStyle = "#bfeaff";
      ctx.beginPath();
      for (const bullet of bullets) {
        const s = view.scale(bullet.y);
        ctx.moveTo(view.x(bullet.x, bullet.y - 7), view.y(bullet.y - 7) - 6 * s);
        ctx.lineTo(view.x(bullet.x, bullet.y + 6), view.y(bullet.y + 6) - 6 * s);
      }
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // The squad: up to 40 soldiers in a spiral, back rows first.
      const shown = Math.min(units, MAX_SHOWN);
      const posts: [number, number][] = [];
      for (let index = 0; index < shown; index++) posts.push(post(index));
      posts.sort((a, b) => a[1] - b[1]);
      for (const [dx, dy] of posts) {
        drawBall(ctx, view, squadX + dx, squadY + dy, 4.5, hurt > 0 ? "#ffffff" : "#4cc2ff");
      }
      const below = squadY + formationRadius() + 4;
      drawLabel(ctx, String(units), view.x(squadX, below), view.y(below) + 12, 18, 1, "#f2f4f8");

      ctx.font = "700 16px system-ui, sans-serif";
      if (toastFor > 0) {
        ctx.fillStyle = `rgba(255,209,102,${Math.min(1, toastFor)})`;
        ctx.fillText(toast, width / 2, 34);
      } else if (foes.some((foe) => foe.kind === "boss")) {
        ctx.fillStyle = "rgba(255,255,255,0.7)";
        ctx.fillText("Boss", width / 2, 34);
      }

      if (time < 5) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillText("Drag to move. Break the gold blocks.", width / 2, height - 30);
      }
      ctx.textBaseline = "alphabetic";
    },
  };
}
