// A tilted camera for games whose logic runs on a flat field. World
// coordinates stay flat (x across, y from the far end towards the player);
// these helpers only change where and how big things are drawn.
//
// The scale is exactly 1 at `anchorY`, the player's line, so touch positions
// on that line need no conversion.

export interface View {
  /** Size multiplier at world depth y: under 1 further away, over 1 nearer. */
  scale(y: number): number;
  /** Screen x of world point (x, y). */
  x(x: number, y: number): number;
  /** Screen y of world depth y. */
  y(y: number): number;
}

export function makeView(width: number, anchorY: number, top = 78, farScale = 0.55): View {
  const k = 1 / farScale - 1;
  // Screen y of the vanishing line, chosen so world y = 0 lands at `top`.
  const horizon = (top - farScale * anchorY) / (1 - farScale);
  // Past the anchor the scale grows quickly; cap it before it runs away.
  const scale = (y: number) => 1 / Math.max(0.3, 1 + (k * (anchorY - y)) / anchorY);
  return {
    scale,
    x: (x, y) => width / 2 + (x - width / 2) * scale(y),
    y: (y) => horizon + (anchorY - horizon) * scale(y),
  };
}

type Ctx = CanvasRenderingContext2D;

/** The field as a receding strip, with cross lines that can scroll towards the player. */
export function drawGround(ctx: Ctx, view: View, width: number, height: number, anchorY: number, scroll = 0): void {
  ctx.fillStyle = "#0b0d13";
  ctx.fillRect(0, 0, width, height);

  const far = -anchorY * 0.35;
  const near = anchorY * 1.6;
  ctx.fillStyle = "#171a25";
  ctx.beginPath();
  ctx.moveTo(view.x(0, far), view.y(far));
  ctx.lineTo(view.x(width, far), view.y(far));
  ctx.lineTo(view.x(width, near), view.y(near));
  ctx.lineTo(view.x(0, near), view.y(near));
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let y = far - (far % 80) + (scroll % 80); y < near; y += 80) {
    ctx.moveTo(view.x(0, y), view.y(y));
    ctx.lineTo(view.x(width, y), view.y(y));
  }
  ctx.stroke();

  ctx.strokeStyle = "rgba(255,255,255,0.16)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (const x of [0, width]) {
    ctx.moveTo(view.x(x, far), view.y(far));
    ctx.lineTo(view.x(x, near), view.y(near));
  }
  ctx.stroke();
}

/** A round unit standing on the ground at (x, y), with a shadow under it. */
export function drawBall(ctx: Ctx, view: View, x: number, y: number, r: number, fill: string, shadow = true): void {
  const s = view.scale(y);
  const sx = view.x(x, y);
  const sy = view.y(y);
  if (shadow) {
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.ellipse(sx, sy, r * s, r * s * 0.4, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(sx, sy - r * s * 0.85, r * s, 0, Math.PI * 2);
  ctx.fill();
}

/** Centred text that shrinks with distance but stays readable. */
export function drawLabel(ctx: Ctx, text: string, sx: number, sy: number, size: number, s: number, fill: string, weight = 800): void {
  ctx.fillStyle = fill;
  ctx.font = `${weight} ${Math.max(10, Math.round(size * s))}px system-ui, sans-serif`;
  ctx.fillText(text, sx, sy);
}

/**
 * A flat panel standing upright at depth y, from x to x + w and `h` tall, like
 * a gate you walk through. Returns the screen centre of the panel for a label.
 */
export function drawPanel(ctx: Ctx, view: View, x: number, y: number, w: number, h: number, fill: string, stroke: string): [number, number, number] {
  const s = view.scale(y);
  const left = view.x(x, y);
  const right = view.x(x + w, y);
  const bottom = view.y(y);
  const tall = h * s;
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(left, bottom - tall, right - left, tall, 8 * s);
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1, 2 * s);
  ctx.stroke();
  return [(left + right) / 2, bottom - tall / 2, s];
}

/**
 * A solid box on the ground covering x..x+w across and y..y+d in depth, `h`
 * tall. Draws the top and the face towards the player. Returns the screen
 * centre of that front face for a label.
 */
export function drawBox(
  ctx: Ctx,
  view: View,
  x: number,
  y: number,
  w: number,
  d: number,
  h: number,
  front: string,
  top: string,
): [number, number, number] {
  const sBack = view.scale(y);
  const sFront = view.scale(y + d);
  const backY = view.y(y) - h * sBack;
  const frontBottom = view.y(y + d);
  const frontTop = frontBottom - h * sFront;
  const fl = view.x(x, y + d);
  const fr = view.x(x + w, y + d);

  ctx.fillStyle = top;
  ctx.beginPath();
  ctx.moveTo(view.x(x, y), backY);
  ctx.lineTo(view.x(x + w, y), backY);
  ctx.lineTo(fr, frontTop);
  ctx.lineTo(fl, frontTop);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = front;
  ctx.fillRect(fl, frontTop, fr - fl, frontBottom - frontTop);
  return [(fl + fr) / 2, (frontTop + frontBottom) / 2, sFront];
}
