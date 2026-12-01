import type { GameDef, GameEnv, GameInstance } from "../shell/types";
import { drawBall, drawBox, drawDiamond, drawGate, drawGround, drawLabel, GROUND_STEP, makeView } from "./perspective.ts";

// Squad Rush: a squad whose soldiers each fire their own weapon. Enemies walk
// at it, gates add or remove soldiers, and gold blocks hold upgrades that are
// won by destroying them before they arrive.

type FoeKind = "grunt" | "brute" | "boss";

interface Foe {
  kind: FoeKind;
  x: number;
  y: number;
  r: number;
  hp: number;
  maxHp: number;
  speed: number;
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

interface Gate {
  y: number;
  /** Soldiers gained (or lost, if negative) on the left and right halves. */
  amounts: [number, number];
}

interface Upgrade {
  label: string;
  /** False once taking it again would do nothing. */
  useful(): boolean;
  apply(): void;
}

/** A block that holds an upgrade. It hurts a squad standing in its half if it arrives intact. */
interface Block {
  x: number;
  w: number;
  y: number;
  hp: number;
  flash: number;
  upgrade: Upgrade;
}

/** A number that floats up from the squad when it gains or loses soldiers. */
interface Floater {
  text: string;
  good: boolean;
  age: number;
}

// Limits. The squad cap is a rule of the game; the other two only bound how
// much is drawn and simulated, and extra soldiers still add their damage.
const MAX_UNITS = 250;
const MAX_SHOWN = 40;
const MAX_SHOOTERS = 30;

// Sizes and speeds, in pixels and pixels per second.
const BULLET_SPEED = 720;
const GATE_H = 44;
const GATE_SPEED = 130;
const BLOCK_H = 56;
const BLOCK_SPEED = 58;

// Tuning. Difficulty rises with `level`, which goes up by one every
// LEVEL_SECONDS. Enemy health follows a power curve rather than doubling, so
// a good run is pressed steadily instead of hitting a wall.
const LEVEL_SECONDS = 14;
const START_UNITS = 5;
const START_FIRE_RATE = 3.2;
const FOE_HP = 2;
const BLOCK_HP = 40;
const HP_GROWTH = 0.45;
const HP_POWER = 2.25;
const BOSS_HP = 120;
const BOSS_EVERY = 26;
const GATE_EVERY = 8;
const BLOCK_EVERY = 15;
/** Soldiers lost when one gets through, by kind. A boss takes half the squad. */
const BITE = { grunt: 1, brute: 4 } as const;
const BOSS_BITE_SHARE = 0.5;
const BLOCK_BITE_SHARE = 0.3;

const SHAPES = {
  grunt: { r: 13, speed: 62, points: 1 },
  brute: { r: 21, speed: 44, points: 3 },
  boss: { r: 44, speed: 20, points: 25 },
} as const;

/** What a test or a bot can see of a run. */
export interface SquadRushView {
  time: number;
  units: number;
  squadX: number;
  squadY: number;
  foes: { kind: FoeKind; x: number; y: number }[];
  gates: { y: number; amounts: [number, number] }[];
  blocks: { x: number; w: number; y: number; hp: number }[];
}

export function createSquadRush(env: GameEnv): GameInstance & { peek(): SquadRushView } {
  const { width, height } = env;
  const squadY = height - Math.max(120, height * 0.17);
  const view = makeView(width, squadY);

  const foes: Foe[] = [];
  const bullets: Bullet[] = [];
  const gates: Gate[] = [];
  const blocks: Block[] = [];
  const floaters: Floater[] = [];

  let units = START_UNITS;
  let squadX = width / 2;
  /** Shots per soldier per second. */
  let fireRate = START_FIRE_RATE;
  let damage = 1;
  let pierce = 0;
  let foeSpeed = 1;

  let time = 0;
  let fireDue = 0;
  let nextShooter = 0;
  let spawnIn = 1.2;
  let gateIn = 3.5;
  let blockIn = 7;
  let bossIn = BOSS_EVERY;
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

  function level(): number {
    return time / LEVEL_SECONDS;
  }

  /** How much tougher things are than at the start of the run. */
  function toughness(): number {
    return Math.pow(1 + HP_GROWTH * level(), HP_POWER);
  }

  function addFoe(kind: FoeKind, x: number, y: number, hp: number): void {
    foes.push({ kind, x, y, hp, maxHp: hp, flash: 0, ...SHAPES[kind] });
  }

  function soldier(x: number, y: number): void {
    const hp = FOE_HP * toughness();
    const brute = level() >= 1 && env.random() < Math.min(0.3, 0.14 + level() * 0.01);
    addFoe(brute ? "brute" : "grunt", x, y, brute ? hp * 5 : hp);
  }

  function addGate(): void {
    const step = 1 + Math.floor(level() / 3);
    const best = step + 1 + Math.floor(env.random() * 3);
    const other = env.random() < 0.45 ? -(1 + step + Math.floor(env.random() * step)) : 1;
    gates.push({ y: -GATE_H, amounts: env.random() < 0.5 ? [best, other] : [other, best] });
  }

  // Each upgrade is worth a little less every time it is taken, so no single
  // one runs away with the game.
  const taken = new Map<string, number>();
  function fading(label: string, bonus: number): number {
    const times = taken.get(label) ?? 0;
    taken.set(label, times + 1);
    return bonus / (1 + 0.5 * times);
  }

  const upgrades: Upgrade[] = [
    {
      label: "Rapid fire",
      useful: () => true,
      apply() {
        fireRate *= 1 + fading(this.label, 0.15);
      },
    },
    {
      label: "Heavy rounds",
      useful: () => true,
      apply() {
        damage *= 1 + fading(this.label, 0.2);
      },
    },
    {
      label: "Piercing shots",
      useful: () => pierce < 3,
      apply() {
        pierce += 1;
      },
    },
    {
      label: "Reinforcements",
      useful: () => units < MAX_UNITS * 0.9,
      apply() {
        gain(Math.max(4, Math.round(units / 5)));
      },
    },
    {
      label: "Slow field",
      useful: () => foeSpeed > 0.65,
      apply() {
        foeSpeed *= 0.92;
      },
    },
  ];

  function addBlock(): void {
    // One half of the lane: stand in front of it to shoot it, or step aside
    // and give the upgrade up.
    const pool = upgrades.filter((upgrade) => upgrade.useful());
    blocks.push({
      x: env.random() < 0.5 ? 10 : width / 2 + 10,
      w: width / 2 - 20,
      y: -BLOCK_H,
      hp: BLOCK_HP * toughness(),
      flash: 0,
      upgrade: pool[Math.floor(env.random() * pool.length)]!,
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

  function gain(count: number): void {
    const added = Math.min(MAX_UNITS, units + count) - units;
    units += added;
    if (added > 0) floaters.push({ text: `+${added}`, good: true, age: 0 });
  }

  function lose(count: number): void {
    const lost = Math.min(units, count);
    units -= lost;
    hurt = 0.25;
    floaters.push({ text: `−${lost}`, good: false, age: 0 });
    env.buzz("light");
    if (units <= 0) {
      const seconds = Math.floor(time);
      env.setNote(`Survived ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`);
      env.end();
    }
  }

  return {
    peek: () => ({
      time,
      units,
      squadX,
      squadY,
      foes: foes.map(({ kind, x, y }) => ({ kind, x, y })),
      gates: gates.map(({ y, amounts }) => ({ y, amounts })),
      blocks: blocks.map(({ x, w, y, hp }) => ({ x, w, y, hp })),
    }),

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
      scroll = (scroll + GATE_SPEED * dt) % GROUND_STEP;
      hurt = Math.max(0, hurt - dt);
      toastFor = Math.max(0, toastFor - dt);
      for (let index = floaters.length - 1; index >= 0; index--) {
        floaters[index]!.age += dt;
        if (floaters[index]!.age > 0.9) floaters.splice(index, 1);
      }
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
        spawnIn = Math.max(0.65, 1.5 - level() * 0.05) * (boss ? 1.8 : 1);
        const count = Math.min(7, 1 + Math.floor(env.random() * (2 + level() * 0.4)));
        for (let index = 0; index < count; index++) {
          soldier(24 + env.random() * (width - 48), -20 - env.random() * 60);
        }
      }
      // A boss and a block never share the field: one would hide the other.
      if (!boss) {
        bossIn -= dt;
        if (bossIn <= 0 && blocks.length === 0) {
          bosses += 1;
          bossIn = Infinity;
          addFoe("boss", width / 2, -50, BOSS_HP * Math.pow(1 + 0.9 * (bosses - 1), 2));
        }
      }
      gateIn -= dt;
      if (gateIn <= 0) {
        gateIn = GATE_EVERY;
        addGate();
      }
      blockIn -= dt;
      if (blockIn <= 0 && !boss) {
        blockIn = BLOCK_EVERY;
        addBlock();
      }

      // Gates take effect when they reach the squad.
      for (let index = gates.length - 1; index >= 0; index--) {
        const gate = gates[index]!;
        gate.y += GATE_SPEED * dt;
        if (gate.y + GATE_H >= squadY - reach) {
          const amount = gate.amounts[squadX < width / 2 ? 0 : 1];
          gates.splice(index, 1);
          if (amount < 0) {
            lose(-amount);
            if (units <= 0) return;
          } else {
            gain(amount);
            env.buzz("light");
          }
        }
      }

      // Blocks: destroyed in time they give their upgrade; otherwise they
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
            lose(Math.max(3, Math.ceil(units * BLOCK_BITE_SHARE)));
            if (units <= 0) return;
          }
        }
      }

      // Bullets. Each is tested along the whole distance it moved this frame,
      // so a slow frame cannot carry it through a target.
      for (let index = bullets.length - 1; index >= 0; index--) {
        const bullet = bullets[index]!;
        const from = bullet.y;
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
          if (from < block.y || bullet.y > block.y + BLOCK_H) continue;
          strike(block);
        }
        for (const foe of foes) {
          if (spent) break;
          if (foe.hp <= 0 || bullet.hit.includes(foe)) continue;
          const reachOfFoe = foe.r + 4;
          if (Math.abs(foe.x - bullet.x) > reachOfFoe) continue;
          if (foe.y < bullet.y - reachOfFoe || foe.y > from + reachOfFoe) continue;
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
            bossIn = BOSS_EVERY;
          }
          continue;
        }
        foe.flash = Math.max(0, foe.flash - dt);
        foe.y += foe.speed * foeSpeed * dt;

        const touching = Math.hypot(foe.x - squadX, foe.y - squadY) < foe.r + reach;
        if (touching || foe.y - foe.r > squadY + reach) {
          foes.splice(index, 1);
          if (foe.kind === "boss") {
            bossIn = BOSS_EVERY;
            lose(Math.max(8, Math.ceil(units * BOSS_BITE_SHARE)));
          } else {
            lose(BITE[foe.kind]);
          }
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
            gate.amounts.forEach((amount, index) => {
              const good = amount > 0;
              const [cx, cy, s] = drawGate(
                ctx,
                view,
                index === 0 ? 8 : width / 2 + 4,
                gate.y + GATE_H,
                width / 2 - 12,
                78,
                good ? "rgba(40,110,150,0.92)" : "rgba(150,50,75,0.92)",
                good ? "#4cc2ff" : "#ff6b8b",
              );
              drawLabel(ctx, good ? `+${amount}` : `−${-amount}`, cx, cy + 1, 24, s, "#f2f4f8");
            });
          },
        });
      }

      for (const block of blocks) {
        items.push({
          y: block.y + BLOCK_H,
          draw() {
            const lit = block.flash > 0;
            const [cx, cy, s] = drawBox(ctx, view, block.x, block.y, block.w, BLOCK_H, 60, lit ? "#b08a2c" : "#8a6a1f", lit ? "#dcb24a" : "#b88f2e");
            drawLabel(ctx, block.upgrade.label, cx, cy - 11 * s, 17, s, "#fff");
            drawLabel(ctx, String(Math.ceil(block.hp)), cx, cy + 13 * s, 15, s, "#ffd166", 700);
          },
        });
      }

      for (const foe of foes) {
        items.push({
          y: foe.y,
          draw() {
            const fill = foe.flash > 0 ? "#ffd0da" : foe.kind === "boss" ? "#d9365e" : foe.kind === "brute" ? "#f0567c" : "#ff6b8b";
            const [cx, cy, s] = drawDiamond(ctx, view, foe.x, foe.y, foe.r, fill);
            if (foe.kind !== "grunt") {
              drawLabel(ctx, String(Math.ceil(foe.hp)), cx, cy + 1, foe.kind === "brute" ? 13 : 17, s, "#fff", 700);
            }
            if (foe.kind === "boss") {
              const w = foe.r * 2 * s;
              const barY = cy - foe.r * s * 1.15 - 12 * s;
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

      // The head count, and the latest gains and losses floating up from it.
      const below = squadY + formationRadius() + 4;
      const countX = view.x(squadX, below);
      const countY = view.y(below) + 12;
      const recent = floaters[floaters.length - 1];
      const pulse = recent && recent.age < 0.25 ? 1 + (0.25 - recent.age) * 1.6 : 1;
      const full = units >= MAX_UNITS;
      drawLabel(ctx, full ? `${units} MAX` : String(units), countX, countY, 18 * pulse, 1, hurt > 0 ? "#ff6b8b" : "#f2f4f8");
      for (const floater of floaters) {
        ctx.globalAlpha = Math.max(0, 1 - floater.age / 0.9);
        drawLabel(ctx, floater.text, countX + 34, countY - 6 - floater.age * 46, 17, 1, floater.good ? "#7ee787" : "#ff6b8b");
      }
      ctx.globalAlpha = 1;

      ctx.font = "700 16px system-ui, sans-serif";
      if (toastFor > 0) {
        ctx.fillStyle = `rgba(255,209,102,${Math.min(1, toastFor)})`;
        ctx.fillText(toast, width / 2, 34);
      }

      if (time < 6) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillText("Drag to move. Don't let them past.", width / 2, height - 44);
        ctx.fillText("Break gold blocks for upgrades.", width / 2, height - 24);
      }
      ctx.textBaseline = "alphabetic";
    },
  };
}

export const squadRush: GameDef = {
  id: "squad-rush",
  name: "Squad Rush",
  tagline: "Grow a squad and shoot through the horde.",
  color: "#ffd166",
  create: createSquadRush,
  preview(player) {
    // A few seconds of play, with the squad steered off centre.
    player.down(180, 500);
    player.wait(3.2);
    player.move(250, 500);
    player.wait(3.3);
  },
};
