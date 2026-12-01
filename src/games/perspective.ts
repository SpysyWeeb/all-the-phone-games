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

/** Distance between the cross lines on the ground, in world units. */
export const GROUND_STEP = 80;

/** The field as a receding strip, with cross lines that can scroll towards the player. */
export function drawGround(ctx: Ctx, view: View, width: number, height: number, anchorY: number, scroll = 0): void {
  ctx.fillStyle = "#0b0d13";
  ctx.fillRect(0, 0, width, height);

  const far = -anchorY * 0.35;
  const near = anchorY * 1.6;
  // Darker in the distance, lighter underfoot.
  const shade = ctx.createLinearGradient(0, view.y(0), 0, view.y(anchorY));
  shade.addColorStop(0, "#12141d");
  shade.addColorStop(1, "#1b1f2c");
  ctx.fillStyle = shade;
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
  for (let y = far - (far % GROUND_STEP) + (scroll % GROUND_STEP); y < near; y += GROUND_STEP) {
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

function shadow(ctx: Ctx, sx: number, sy: number, rx: number): void {
  ctx.fillStyle = "rgba(0,0,0,0.35)";
  ctx.beginPath();
  ctx.ellipse(sx, sy, rx, rx * 0.4, 0, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * A round unit standing on the ground at (x, y): the player's side. It is
 * never drawn smaller than `minR` pixels, so distant ones stay visible.
 */
export function drawBall(ctx: Ctx, view: View, x: number, y: number, r: number, fill: string, withShadow = true, minR = 0): void {
  const size = Math.max(minR, r * view.scale(y));
  const sx = view.x(x, y);
  const sy = view.y(y);
  if (withShadow) shadow(ctx, sx, sy + size * 0.15, size * 1.1);
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(sx, sy - size * 0.85, size, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * A diamond-shaped unit standing on the ground at (x, y): the enemy's side.
 * The different shape tells the sides apart without relying on colour.
 * Returns the screen centre and scale, for a label on it.
 */
export function drawDiamond(ctx: Ctx, view: View, x: number, y: number, r: number, fill: string, minR = 0): [number, number, number] {
  const s = view.scale(y);
  const size = Math.max(minR, r * s);
  const sx = view.x(x, y);
  const sy = view.y(y);
  const cy = sy - size * 0.95;
  shadow(ctx, sx, sy + size * 0.15, size * 1.05);
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(sx, cy - size * 1.15);
  ctx.lineTo(sx + size * 1.05, cy);
  ctx.lineTo(sx, cy + size * 1.15);
  ctx.lineTo(sx - size * 1.05, cy);
  ctx.closePath();
  ctx.fill();
  return [sx, cy, s];
}

/** Centred text that shrinks with distance but stays readable. */
export function drawLabel(ctx: Ctx, text: string, sx: number, sy: number, size: number, s: number, fill: string, weight = 800): void {
  ctx.fillStyle = fill;
  ctx.font = `${weight} ${Math.max(11, Math.round(size * s))}px system-ui, sans-serif`;
  ctx.fillText(text, sx, sy);
}

/**
 * A gate standing at depth y, from x to x + w and `h` tall: two posts, a
 * banner across the top and an opening underneath to walk through. Returns the
 * screen centre of the banner and the scale, for a label.
 */
export function drawGate(ctx: Ctx, view: View, x: number, y: number, w: number, h: number, fill: string, stroke: string): [number, number, number] {
  const s = view.scale(y);
  const left = view.x(x, y);
  const right = view.x(x + w, y);
  const ground = view.y(y);
  const tall = h * s;
  const post = Math.max(2, 4 * s);
  const banner = tall * 0.58;

  // Where it meets the ground.
  ctx.fillStyle = "rgba(0,0,0,0.3)";
  ctx.fillRect(left, ground - 1.5 * s, right - left, 4 * s);

  ctx.fillStyle = stroke;
  ctx.fillRect(left, ground - tall, post, tall);
  ctx.fillRect(right - post, ground - tall, post, tall);

  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(left, ground - tall, right - left, banner, 5 * s);
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = Math.max(1, 2 * s);
  ctx.stroke();
  return [(left + right) / 2, ground - tall + banner / 2, s];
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

  ctx.fillStyle = "rgba(0,0,0,0.3)";
  ctx.fillRect(fl, frontBottom - 1.5 * sFront, fr - fl, 5 * sFront);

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

// ---- Additions for Squad Rush's three-lane field. These only add to the
// current path or fill one shape each, so a caller can batch many same-colour
// shapes into one fill. None of the helpers above changed.

/** A flat strip of ground from x0 to x1 across and y0 to y1 in depth, filled in one call. */
export function drawStrip(ctx: Ctx, view: View, x0: number, x1: number, y0: number, y1: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.moveTo(view.x(x0, y0), view.y(y0));
  ctx.lineTo(view.x(x1, y0), view.y(y0));
  ctx.lineTo(view.x(x1, y1), view.y(y1));
  ctx.lineTo(view.x(x0, y1), view.y(y1));
  ctx.closePath();
  ctx.fill();
}

/**
 * Adds a flat tile lying on the ground (x..x+w, y..y+d) to the current path, raised `h` pixels at scale 1. The
 * outline is left open: it is for fills, which close every outline themselves (one call fewer per tile).
 */
export function tracePlate(ctx: Ctx, view: View, x: number, y: number, w: number, d: number, h = 0): void {
  const back = view.scale(y);
  const front = view.scale(y + d);
  ctx.moveTo(view.x(x, y), view.y(y) - h * back);
  ctx.lineTo(view.x(x + w, y), view.y(y) - h * back);
  ctx.lineTo(view.x(x + w, y + d), view.y(y + d) - h * front);
  ctx.lineTo(view.x(x, y + d), view.y(y + d) - h * front);
}

/** Adds an enemy-style diamond standing at (x, y) to the current path, with no shadow. Open outline, for fills (as tracePlate). */
export function traceDiamond(ctx: Ctx, view: View, x: number, y: number, r: number, minR = 0): void {
  const size = Math.max(minR, r * view.scale(y));
  const sx = view.x(x, y);
  const cy = view.y(y) - size * 0.95;
  ctx.moveTo(sx, cy - size * 1.15);
  ctx.lineTo(sx + size * 1.05, cy);
  ctx.lineTo(sx, cy + size * 1.15);
  ctx.lineTo(sx - size * 1.05, cy);
}

/** Adds a player-style round unit standing at (x, y) to the current path, with no shadow. */
export function traceBall(ctx: Ctx, view: View, x: number, y: number, r: number, minR = 0): void {
  const size = Math.max(minR, r * view.scale(y));
  const sx = view.x(x, y);
  const sy = view.y(y) - size * 0.85;
  ctx.moveTo(sx + size, sy);
  ctx.arc(sx, sy, size, 0, Math.PI * 2);
}

/** A rounded label backing in screen pixels, centred on (cx, cy). */
export function drawPill(ctx: Ctx, cx: number, cy: number, w: number, h: number, fill: string): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(cx - w / 2, cy - h / 2, w, h, h / 2);
  ctx.fill();
}
