import type { GameDef, GameEnv, GameInstance } from "../shell/types";

interface Row {
  y: number;
  /** Which of the three lanes hold an obstacle. */
  blocked: [boolean, boolean, boolean];
  hue: number;
  passed: boolean;
}

const LANES = 3;
// Sliding the thumb this far changes one lane. Carrying on the same way
// changes another lane for every further SLIDE_MORE, so a short slide is one
// lane and a long one is two, all without lifting.
const SLIDE_FIRST = 22;
const SLIDE_MORE = 46;

function create(env: GameEnv): GameInstance {
  const { width, height } = env;
  const roadW = Math.min(width - 32, 360);
  const roadX = (width - roadW) / 2;
  const laneW = roadW / LANES;
  const carW = laneW * 0.56;
  const carH = carW * 1.5;
  const carY = height - carH - Math.max(90, height * 0.14);
  const blockH = carW;
  const rowGap = height * 0.44;
  // Never so fast that there is under ~0.4s between rows to change lane.
  const maxSpeed = rowGap / 0.4;

  const rows: Row[] = [];
  let lane = 1;
  let carX = laneX(1);
  let speed = 330;
  let passed = 0;
  let scroll = 0;
  let safeLane = 1;
  /** Where the next lane change is measured from while a thumb is down. */
  let anchorX: number | null = null;
  /** Direction of the last lane change in this touch; 0 before the first. */
  let slid = 0;

  function laneX(index: number): number {
    return roadX + laneW * index + laneW / 2;
  }

  function spawn(y: number): void {
    // The open lane drifts by at most one per row, so every row is reachable.
    safeLane = Math.max(0, Math.min(LANES - 1, safeLane + Math.floor(env.random() * 3) - 1));
    const blocked: [boolean, boolean, boolean] = [false, false, false];
    const others = [0, 1, 2].filter((index) => index !== safeLane);
    const both = env.random() < Math.min(0.2 + passed * 0.012, 0.65);
    if (both) {
      for (const index of others) blocked[index] = true;
    } else {
      blocked[others[Math.floor(env.random() * others.length)]!] = true;
    }
    rows.push({ y, blocked, hue: 340 + env.random() * 50, passed: false });
  }

  function move(delta: number): void {
    const next = Math.max(0, Math.min(LANES - 1, lane + delta));
    if (next !== lane) {
      lane = next;
      env.buzz("light");
    }
  }

  // The first row starts further away so there is time to read the hint.
  spawn(-rowGap);

  return {
    pointerDown(x) {
      anchorX = x;
      slid = 0;
    },

    pointerMove(x) {
      if (anchorX === null) return;
      // One lane per step of thumb travel. The anchor follows each step, so
      // sliding back the other way responds straight away.
      for (;;) {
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
      // A tap without a slide steers towards the side that was tapped.
      if (anchorX !== null && slid === 0) move(x < width / 2 ? -1 : 1);
      anchorX = null;
    },

    pointerCancel() {
      // An interrupted touch is not a tap.
      anchorX = null;
    },

    update(dt) {
      speed = Math.min(speed + dt * 9, maxSpeed);
      scroll = (scroll + speed * dt) % 64;
      carX += (laneX(lane) - carX) * Math.min(1, dt * 22);

      for (const row of rows) {
        row.y += speed * dt;

        if (!row.passed && row.y > carY + carH) {
          row.passed = true;
          passed += 1;
          env.setScore(passed);
        }

        // Slightly forgiving hitbox: a graze is not a crash.
        const overlapsY = row.y + blockH > carY + 6 && row.y < carY + carH - 6;
        if (!overlapsY) continue;
        for (let index = 0; index < LANES; index++) {
          if (row.blocked[index] && Math.abs(laneX(index) - carX) < carW - 8) {
            env.end();
            return;
          }
        }
      }

      const last = rows[rows.length - 1]!;
      if (last.y > rowGap - blockH) spawn(last.y - rowGap);
      while (rows.length > 0 && rows[0]!.y > height) rows.shift();
    },

    render(ctx) {
      ctx.fillStyle = "#12141c";
      ctx.fillRect(0, 0, width, height);

      ctx.fillStyle = "#1c1f2b";
      ctx.fillRect(roadX, 0, roadW, height);

      ctx.fillStyle = "rgba(255,255,255,0.14)";
      for (let index = 1; index < LANES; index++) {
        for (let y = scroll - 64; y < height; y += 64) {
          ctx.fillRect(roadX + laneW * index - 2, y, 4, 30);
        }
      }

      for (const row of rows) {
        ctx.fillStyle = `hsl(${row.hue} 80% 60%)`;
        for (let index = 0; index < LANES; index++) {
          if (!row.blocked[index]) continue;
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

      if (passed === 0) {
        ctx.fillStyle = "rgba(255,255,255,0.6)";
        ctx.font = "600 16px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Slide your thumb to change lane", width / 2, height - 40);
      }
    },
  };
}

export const laneDodger: GameDef = {
  id: "lane-dodger",
  name: "Lane Dodger",
  tagline: "Slide between lanes. It only gets faster.",
  color: "#ff6b8b",
  create,
  preview(player) {
    // Slide out of the way of the first row, then stop with the next one coming.
    player.wait(1);
    player.down(180, 400);
    player.move(206, 400);
    player.up();
    player.wait(2.5);
  },
};
