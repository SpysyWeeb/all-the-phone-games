import type { Choice, GameDef, GameEnv, GameInstance } from "../shell/types";

type FoeKind = "grunt" | "brute" | "boss" | "base";

interface Foe {
  kind: FoeKind;
  x: number;
  y: number;
  r: number;
  hp: number;
  maxHp: number;
  speed: number;
  /** Units the squad loses if this foe reaches it. */
  bite: number;
  points: number;
  flash: number;
  /** Bases only: seconds until the next soldier comes out. */
  spawnIn: number;
  /** Bases only: soldiers sent so far; they come faster as it grows. */
  sent: number;
  /** Stages soldiers: how far to the side of the squad they aim, to flank it. */
  flank: number;
}

interface Bullet {
  x: number;
  y: number;
  damage: number;
  /** How many more foes this bullet can pass through. */
  pierce: number;
  hit: Foe[];
}

interface GateSide {
  label: string;
  good: boolean;
  apply(units: number): number;
}

interface Gate {
  y: number;
  sides: [GateSide, GateSide];
}

interface Upgrade extends Choice {
  apply(): void;
}

const MAX_UNITS = 250;
const BULLET_SPEED = 720;
const GATE_H = 44;
const GATE_SPEED = 130;

function create(env: GameEnv, mode = "endless"): GameInstance {
  const { width, height } = env;
  const stages = mode === "stages";
  const squadY = height - Math.max(120, height * 0.17);
  const baseY = Math.max(130, height * 0.17);

  const foes: Foe[] = [];
  const bullets: Bullet[] = [];
  const gates: Gate[] = [];

  let units = 5;
  let squadX = width / 2;
  let fireRate = 3.2;
  let damage = 1;
  let pierce = 0;
  let foeSpeed = 1;

  let time = 0;
  let fireIn = 0;
  let spawnIn = 1.2;
  let gateIn = 3.5;
  let bossIn = 26;
  let bosses = 0;
  let stage = 1;
  let score = 0;
  let scroll = 0;
  let dragX: number | null = null;
  let hurt = 0;
  /** A question is open or about to open; nothing should spawn or end. */
  let waiting = false;

  function formationRadius(): number {
    return 6 + 5.2 * Math.sqrt(Math.min(units, 40));
  }

  /** Difficulty step: rises with time in Endless, with the stage in Stages. */
  function level(): number {
    return stages ? stage - 1 : time / 14;
  }

  function addFoe(kind: FoeKind, x: number, y: number, hp: number): Foe {
    const shape = {
      grunt: { r: 13, speed: 62, bite: 1, points: 1 },
      brute: { r: 21, speed: 44, bite: 4, points: 3 },
      boss: { r: 46, speed: 20, bite: MAX_UNITS, points: 25 },
      base: { r: 34, speed: 0, bite: 0, points: 10 },
    }[kind];
    const foe: Foe = { kind, x, y, hp, maxHp: hp, flash: 0, spawnIn: 1.5, sent: 0, flank: 0, ...shape };
    foes.push(foe);
    return foe;
  }

  /** `tough` scales health further; bases use it to press harder over time. */
  function soldier(x: number, y: number, tough = 1): void {
    const hp = 2 * Math.pow(stages ? 1.4 : 1.3, level()) * tough;
    const brute = level() >= 1 && Math.random() < 0.16;
    const foe = addFoe(brute ? "brute" : "grunt", x, y, brute ? hp * 5 : hp);
    // Hits harder as the run goes on.
    foe.bite += Math.floor(level() / 3) * (brute ? 2 : 1);
    foe.flank = (Math.random() - 0.5) * 150;
  }

  function setUpStage(): void {
    const count = Math.min(1 + Math.floor((stage - 1) / 2), 3);
    const hp = 70 * Math.pow(1.6, stage - 1);
    for (let index = 0; index < count; index++) {
      addFoe("base", (width * (index + 1)) / (count + 1), baseY, hp).spawnIn = 1 + index * 0.6;
    }
  }

  function addGate(): void {
    const step = 1 + Math.floor(level() / 2);
    const plus = (amount: number): GateSide => ({
      label: `+${amount}`,
      good: true,
      apply: (count) => count + amount,
    });
    const minus = (amount: number): GateSide => ({
      label: `−${amount}`,
      good: false,
      apply: (count) => count - amount,
    });
    const double: GateSide = { label: "×2", good: true, apply: (count) => count * 2 };

    const best = units < 30 && Math.random() < 0.1 ? double : plus(step + 1 + Math.floor(Math.random() * 3));
    const other = Math.random() < 0.45 ? minus(1 + step + Math.floor(Math.random() * step)) : plus(1);
    gates.push({ y: -GATE_H, sides: Math.random() < 0.5 ? [best, other] : [other, best] });
  }

  const upgrades: Upgrade[] = [
    {
      title: "Rapid fire",
      detail: "Shoot 25% faster.",
      apply: () => {
        fireRate *= 1.25;
      },
    },
    {
      title: "Heavy rounds",
      detail: "Every shot does 40% more damage.",
      apply: () => {
        damage *= 1.4;
      },
    },
    {
      title: "Reinforcements",
      detail: "Add a quarter more soldiers (at least 5).",
      apply: () => {
        units = Math.min(MAX_UNITS, units + Math.max(5, Math.round(units / 4)));
      },
    },
    {
      title: "Piercing shots",
      detail: "Shots pass through one more enemy.",
      apply: () => {
        pierce += 1;
      },
    },
    {
      title: "Slow field",
      detail: "Enemies move 12% slower.",
      apply: () => {
        foeSpeed *= 0.88;
      },
    },
  ];

  /** Offers three random upgrades, applies the pick, then runs `then`. */
  function offerUpgrade(prompt: string, then: () => void): void {
    waiting = true;
    const pool = [...upgrades];
    const offer: Upgrade[] = [];
    while (offer.length < 3) offer.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]!);
    void env.choose(prompt, offer).then((index) => {
      offer[index]!.apply();
      waiting = false;
      then();
    });
  }

  function addScore(points: number): void {
    score += points;
    env.setScore(score);
  }

  function killed(foe: Foe): void {
    if (stages) {
      // Stages are scored by stages cleared, not by kills.
      if (foe.kind === "base" && !foes.some((other) => other.kind === "base" && other !== foe)) {
        env.buzz("heavy");
        foes.length = 0;
        bullets.length = 0;
        addScore(1);
        stage += 1;
        offerUpgrade(`Stage ${stage - 1} cleared`, setUpStage);
      }
      return;
    }
    addScore(foe.points);
    if (foe.kind === "boss") {
      env.buzz("heavy");
      offerUpgrade("Boss down", () => {
        bossIn = 26;
      });
    }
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

  if (stages) setUpStage();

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
      if (waiting) return;
      time += dt;
      scroll = (scroll + GATE_SPEED * dt) % 80;
      hurt = Math.max(0, hurt - dt);
      const reach = formationRadius();

      // Fire: a few streams whose damage adds up to the whole squad's.
      fireIn -= dt;
      while (fireIn <= 0) {
        fireIn += 1 / fireRate;
        const streams = Math.min(units, 6);
        for (let index = 0; index < streams; index++) {
          bullets.push({
            x: squadX + ((index + 0.5) / streams - 0.5) * reach * 1.6,
            y: squadY - reach,
            damage: (damage * units) / streams,
            pierce,
            hit: [],
          });
        }
      }

      // Spawning.
      if (stages) {
        for (const foe of foes) {
          if (foe.kind !== "base") continue;
          foe.spawnIn -= dt;
          if (foe.spawnIn <= 0) {
            // Each base sends soldiers faster, and tougher ones, the longer it stands.
            foe.sent += 1;
            foe.spawnIn = Math.max(0.35, (2.4 - 0.1 * stage) * Math.pow(0.96, foe.sent));
            soldier(foe.x + (Math.random() - 0.5) * 30, foe.y + foe.r, Math.pow(1.04, foe.sent));
          }
        }
      } else {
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
      }
      gateIn -= dt;
      if (gateIn <= 0) {
        gateIn = stages ? 9 : 8;
        addGate();
      }

      // Gates take effect when they reach the squad.
      for (let index = gates.length - 1; index >= 0; index--) {
        const gate = gates[index]!;
        gate.y += GATE_SPEED * dt;
        if (gate.y + GATE_H >= squadY - reach) {
          const side = gate.sides[squadX < width / 2 ? 0 : 1];
          const before = units;
          units = Math.min(MAX_UNITS, Math.round(side.apply(units)));
          gates.splice(index, 1);
          if (units < before) loseUnits(0);
          else env.buzz("light");
          if (units <= 0) return;
        }
      }

      // Bullets.
      for (let index = bullets.length - 1; index >= 0; index--) {
        const bullet = bullets[index]!;
        bullet.y -= BULLET_SPEED * dt;
        let spent = bullet.y < -10;
        for (const foe of foes) {
          if (spent) break;
          if (foe.hp <= 0 || bullet.hit.includes(foe)) continue;
          if (Math.hypot(foe.x - bullet.x, foe.y - bullet.y) > foe.r + 4) continue;
          foe.hp -= bullet.damage;
          foe.flash = 0.08;
          bullet.hit.push(foe);
          if (bullet.pierce <= 0) spent = true;
          bullet.pierce -= 1;
        }
        if (spent) bullets.splice(index, 1);
      }

      // Foes: die, move, and bite the squad on contact.
      for (let index = foes.length - 1; index >= 0; index--) {
        const foe = foes[index]!;
        if (foe.hp <= 0) {
          foes.splice(index, 1);
          killed(foe);
          if (waiting) return;
          continue;
        }
        foe.flash = Math.max(0, foe.flash - dt);
        if (foe.kind === "base") continue;

        const pace = foe.speed * foeSpeed * dt;
        if (stages) {
          // Soldiers from a base head for the squad.
          const dx = squadX + foe.flank - foe.x;
          const dy = squadY - foe.y;
          const distance = Math.hypot(dx, dy) || 1;
          foe.x += (dx / distance) * pace;
          foe.y += (dy / distance) * pace;
        } else {
          foe.y += pace;
        }

        if (Math.hypot(foe.x - squadX, foe.y - squadY) < foe.r + reach) {
          foes.splice(index, 1);
          loseUnits(foe.bite);
          if (units <= 0) return;
        } else if (foe.y - foe.r > squadY + reach) {
          // Got past the squad: that costs soldiers too, and a boss ends the run.
          foes.splice(index, 1);
          loseUnits(foe.kind === "boss" ? units : foe.bite);
          if (units <= 0) return;
        }
      }
    },

    render(ctx) {
      ctx.fillStyle = "#12141c";
      ctx.fillRect(0, 0, width, height);

      // Ground marks drifting down give a sense of advancing.
      ctx.fillStyle = "rgba(255,255,255,0.05)";
      for (let y = scroll - 80; y < height; y += 80) {
        ctx.fillRect(width * 0.2, y, 3, 26);
        ctx.fillRect(width * 0.5 - 1, y + 40, 3, 26);
        ctx.fillRect(width * 0.8, y, 3, 26);
      }

      ctx.textAlign = "center";
      ctx.textBaseline = "middle";

      for (const gate of gates) {
        gate.sides.forEach((side, index) => {
          const x = index === 0 ? 8 : width / 2 + 4;
          const w = width / 2 - 12;
          ctx.fillStyle = side.good ? "rgba(76,194,255,0.3)" : "rgba(255,107,139,0.3)";
          ctx.beginPath();
          ctx.roundRect(x, gate.y, w, GATE_H, 10);
          ctx.fill();
          ctx.strokeStyle = side.good ? "#4cc2ff" : "#ff6b8b";
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.fillStyle = "#f2f4f8";
          ctx.font = "800 22px system-ui, sans-serif";
          ctx.fillText(side.label, x + w / 2, gate.y + GATE_H / 2 + 1);
        });
      }

      for (const foe of foes) {
        const lit = foe.flash > 0;
        if (foe.kind === "base") {
          ctx.fillStyle = lit ? "#ffd0da" : "#b8405c";
          ctx.beginPath();
          ctx.roundRect(foe.x - foe.r, foe.y - foe.r, foe.r * 2, foe.r * 2, 10);
          ctx.fill();
        } else {
          ctx.fillStyle = lit ? "#ffd0da" : foe.kind === "boss" ? "#d9365e" : foe.kind === "brute" ? "#f0567c" : "#ff6b8b";
          ctx.beginPath();
          ctx.arc(foe.x, foe.y, foe.r, 0, Math.PI * 2);
          ctx.fill();
        }
        if (foe.kind !== "grunt") {
          ctx.fillStyle = "#fff";
          ctx.font = `700 ${foe.kind === "brute" ? 13 : 17}px system-ui, sans-serif`;
          ctx.fillText(String(Math.ceil(foe.hp)), foe.x, foe.y + 1);
        }
        if (foe.kind === "boss" || foe.kind === "base") {
          const w = foe.r * 2;
          ctx.fillStyle = "rgba(255,255,255,0.15)";
          ctx.fillRect(foe.x - foe.r, foe.y - foe.r - 12, w, 5);
          ctx.fillStyle = "#ffd166";
          ctx.fillRect(foe.x - foe.r, foe.y - foe.r - 12, w * Math.max(0, foe.hp / foe.maxHp), 5);
        }
      }

      ctx.fillStyle = "#bfeaff";
      for (const bullet of bullets) ctx.fillRect(bullet.x - 1.5, bullet.y - 7, 3, 12);

      // The squad: up to 40 dots in a spiral, with the real count above.
      const shown = Math.min(units, 40);
      ctx.fillStyle = hurt > 0 ? "#ffffff" : "#4cc2ff";
      for (let index = 0; index < shown; index++) {
        const radius = 5.2 * Math.sqrt(index);
        const angle = index * 2.4;
        ctx.beginPath();
        ctx.arc(squadX + Math.cos(angle) * radius, squadY + Math.sin(angle) * radius, 4.5, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#f2f4f8";
      ctx.font = "800 18px system-ui, sans-serif";
      ctx.fillText(String(units), squadX, squadY + formationRadius() + 16);

      ctx.fillStyle = "rgba(255,255,255,0.7)";
      ctx.font = "700 16px system-ui, sans-serif";
      if (stages) ctx.fillText(`Stage ${stage}`, width / 2, 34);
      else if (foes.some((foe) => foe.kind === "boss")) ctx.fillText("Boss", width / 2, 34);

      if (time < 4) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.fillText(
          stages ? "Drag to aim. Destroy the bases." : "Drag to move. Pick the better gate.",
          width / 2,
          height - 36,
        );
      }
      ctx.textBaseline = "alphabetic";
    },
  };
}

export const squadRush: GameDef = {
  id: "squad-rush",
  name: "Squad Rush",
  tagline: "Grow a squad, pick upgrades, hold the line.",
  color: "#ffd166",
  modes: [
    { id: "endless", name: "Endless", tagline: "Waves and bosses until you fall." },
    { id: "stages", name: "Stages", tagline: "Destroy the bases to advance." },
  ],
  create,
};
