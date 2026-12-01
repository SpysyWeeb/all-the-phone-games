import type { GameDef, GameEnv, GameInstance } from "../shell/types";

interface Block {
  x: number;
  w: number;
  hue: number;
}

interface Scrap {
  x: number;
  y: number;
  w: number;
  vy: number;
  hue: number;
}

const BLOCK_H = 34;
const PERFECT = 5;

function create(env: GameEnv): GameInstance {
  const { width, height } = env;
  const baseW = Math.min(width * 0.6, 260);
  const stack: Block[] = [{ x: (width - baseW) / 2, w: baseW, hue: 200 }];
  const scraps: Scrap[] = [];

  let mover: Block = spawn();
  let dir = 1;
  let speed = 170;
  let camera = 0;
  let flash = 0;

  function spawn(): Block {
    const top = stack[stack.length - 1]!;
    const fromLeft = stack.length % 2 === 0;
    return { x: fromLeft ? -top.w : width, w: top.w, hue: (top.hue + 14) % 360 };
  }

  // y of the top edge of the block at a given stack index, before camera scroll.
  function rowY(index: number): number {
    return height - 90 - (index + 1) * BLOCK_H;
  }

  function drop(): void {
    const top = stack[stack.length - 1]!;
    let x = mover.x;
    let w = mover.w;
    const offset = x - top.x;

    if (Math.abs(offset) <= PERFECT) {
      x = top.x;
      flash = 1;
      env.buzz("light");
    } else {
      const left = Math.max(x, top.x);
      const right = Math.min(x + w, top.x + top.w);
      if (right - left <= 0) {
        scraps.push({ x, y: rowY(stack.length), w, vy: 0, hue: mover.hue });
        mover.w = 0;
        env.end();
        return;
      }
      // The part hanging over the edge falls away.
      const cutX = offset > 0 ? right : x;
      scraps.push({ x: cutX, y: rowY(stack.length), w: w - (right - left), vy: 0, hue: mover.hue });
      x = left;
      w = right - left;
    }

    stack.push({ x, w, hue: mover.hue });
    env.setScore(stack.length - 1);
    speed = Math.min(170 + (stack.length - 1) * 9, 520);
    mover = spawn();
    dir = mover.x < 0 ? 1 : -1;
  }

  return {
    pointerDown: drop,

    update(dt) {
      mover.x += dir * speed * dt;
      if (mover.x <= -mover.w * 0.5 && dir < 0) dir = 1;
      if (mover.x + mover.w >= width + mover.w * 0.5 && dir > 0) dir = -1;

      // Keep the top of the tower around the middle of the screen.
      const target = Math.max(0, height * 0.45 - rowY(stack.length));
      camera += (target - camera) * Math.min(1, dt * 6);

      for (const scrap of scraps) {
        scrap.vy += 1800 * dt;
        scrap.y += scrap.vy * dt;
      }
      while (scraps.length > 0 && scraps[0]!.y - camera > height + 200) scraps.shift();
      flash = Math.max(0, flash - dt * 3);
    },

    render(ctx) {
      ctx.fillStyle = "#12141c";
      ctx.fillRect(0, 0, width, height);

      const first = Math.max(0, Math.floor(stack.length - (height + camera) / BLOCK_H) - 1);
      for (let i = first; i < stack.length; i++) {
        const block = stack[i]!;
        ctx.fillStyle = `hsl(${block.hue} 70% 58%)`;
        ctx.fillRect(block.x, rowY(i) + camera, block.w, BLOCK_H - 2);
      }

      if (flash > 0) {
        const top = stack[stack.length - 1]!;
        ctx.fillStyle = `rgba(255,255,255,${flash * 0.6})`;
        ctx.fillRect(top.x, rowY(stack.length - 1) + camera, top.w, BLOCK_H - 2);
      }

      for (const scrap of scraps) {
        ctx.fillStyle = `hsl(${scrap.hue} 70% 42%)`;
        ctx.fillRect(scrap.x, scrap.y + camera, scrap.w, BLOCK_H - 2);
      }

      if (mover.w > 0) {
        ctx.fillStyle = `hsl(${mover.hue} 70% 58%)`;
        ctx.fillRect(mover.x, rowY(stack.length) + camera, mover.w, BLOCK_H - 2);
      }

      if (stack.length === 1) {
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
  create,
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
