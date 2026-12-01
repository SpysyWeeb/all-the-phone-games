// Unmix: colours, marks and layout. Pure data and arithmetic, no state. The
// layout depends on the screen size only; the level content never does.

import { MAX_COLUMNS } from "./colour-sort-rules.ts";

// ---------------------------------------------------------------- colours and marks

/**
 * Nine colours in the order levels bring them in (every prefix keeps the
 * colours as far apart as possible for normal, protan, deutan and tritan
 * vision; research/look-and-touch.md 3.3), index = colour number.
 */
export const COLOURS: readonly string[] = [
  "",
  "#ffd166",
  "#4f6ff2",
  "#e8483f",
  "#4cc2ff",
  "#ff8fa8",
  "#7fc236",
  "#a583f5",
  "#d44fc0",
  "#1fa66a",
];

export type Mark = "" | "dot" | "square" | "triangle" | "plus" | "bars" | "half" | "bowtie" | "bar" | "zigzag";

/**
 * One mark per colour, drawn in INK on every unit. Every pair differs by shape
 * alone: no pair is the same shape turned, and no pair differs only by being
 * filled or outlined.
 */
export const MARKS: readonly Mark[] = ["", "dot", "square", "triangle", "plus", "bars", "half", "bowtie", "bar", "zigzag"];

/** Marks drawn with a line rather than filled. */
export function strokedMark(mark: Mark): boolean {
  return mark === "plus" || mark === "bars" || mark === "zigzag";
}

/**
 * Adds a mark of radius r centred on (cx, cy) to the current path (no
 * beginPath, no fill or stroke, so many marks are drawn with one call).
 */
export function addMark(ctx: CanvasRenderingContext2D, mark: Mark, cx: number, cy: number, r: number): void {
  switch (mark) {
    case "dot":
      ctx.moveTo(cx + r * 0.8, cy);
      ctx.arc(cx, cy, r * 0.8, 0, Math.PI * 2);
      break;
    case "square":
      ctx.rect(cx - r * 0.72, cy - r * 0.72, r * 1.44, r * 1.44);
      break;
    case "triangle":
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx + r * 0.95, cy + r * 0.72);
      ctx.lineTo(cx - r * 0.95, cy + r * 0.72);
      ctx.closePath();
      break;
    case "plus":
      ctx.moveTo(cx - r, cy);
      ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r);
      ctx.lineTo(cx, cy + r);
      break;
    case "bars":
      ctx.moveTo(cx - r * 0.45, cy - r * 0.85);
      ctx.lineTo(cx - r * 0.45, cy + r * 0.85);
      ctx.moveTo(cx + r * 0.45, cy - r * 0.85);
      ctx.lineTo(cx + r * 0.45, cy + r * 0.85);
      break;
    case "half":
      ctx.moveTo(cx + r * 0.95, cy + r * 0.4);
      ctx.arc(cx, cy + r * 0.4, r * 0.95, 0, Math.PI, true);
      ctx.closePath();
      break;
    case "bowtie":
      ctx.moveTo(cx - r, cy - r * 0.8);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx - r, cy + r * 0.8);
      ctx.closePath();
      ctx.moveTo(cx + r, cy - r * 0.8);
      ctx.lineTo(cx, cy);
      ctx.lineTo(cx + r, cy + r * 0.8);
      ctx.closePath();
      break;
    case "bar":
      ctx.rect(cx - r, cy - r * 0.3, r * 2, r * 0.6);
      break;
    case "zigzag":
      ctx.moveTo(cx - r, cy + r * 0.6);
      ctx.lineTo(cx - r / 3, cy - r * 0.6);
      ctx.lineTo(cx + r / 3, cy + r * 0.6);
      ctx.lineTo(cx + r, cy - r * 0.6);
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------- layout, in CSS pixels

/** The board starts below the shell's HUD row (pause button and corner number end at y = 54) and the LEVEL caption. */
export const TOP = 66;
/** Least margin at each side of the screen. */
export const SIDE = 14;
/** Gap between columns in a row. */
export const GAP = 12;
/** Gap between the two rows (below a column's head room). */
export const ROW_GAP = 14;
/** Room above each column for its lifted band. */
export const HEAD = 18;
/** Inner padding of a column. */
export const PAD = 4;
/** Widest a column is drawn. */
export const MAX_W = 84;
/** Tallest one unit (its pitch: the drawn block is 2 px less). */
export const MAX_UNIT = 56;
/** A unit is never taller than this share of the column's inner width. */
const UNIT_ASPECT = 1.1;
/** In choosing one or two rows, a unit's height counts this much against the column's inner width. */
const HEIGHT_WEIGHT = 1.3;
/** A later arrangement must beat the kept one by more than this (so ties keep one row). */
const ARRANGEMENT_MARGIN = 0.5;
/** Share of the free height left above the block of columns (a little above the middle). */
const BLOCK_RISE = 0.42;
/** The button row: height, and its lower edge's distance above the canvas bottom. */
export const BAR_H = 52;
export const BAR_BOTTOM = 28;
/** The message line's band above the buttons. */
export const MSG_H = 40;
/** How far a chosen band lifts. */
export const LIFT = 12;
/** Most columns in one row. */
export const MAX_PER_ROW = 5;

export interface Layout {
  /** 1 or 2. */
  rows: number;
  /** Column width and the height of one unit. */
  w: number;
  unit: number;
  /** Height of a column's slot: cap units plus padding. */
  slotH: number;
  /** Left edge and slot top of every column. */
  x: Float32Array;
  y: Float32Array;
  /** Top of the button row, and the middle of the message line above it. */
  barY: number;
  msgY: number;
}

/**
 * Places n columns of capacity cap in one or two rows (at most MAX_PER_ROW to
 * a row): keeps the arrangement whose units are biggest (width and height
 * weighed together); rows share columns evenly, longer row first; each row is
 * centred; the block sits a little above the middle of the free space.
 */
export function layoutFor(width: number, height: number, n: number, cap: number): Layout {
  const barY = height - BAR_BOTTOM - BAR_H;
  const areaH = barY - MSG_H - TOP;
  let bestRows = 0;
  let bestW = 0;
  let bestUnit = 0;
  let bestScore = -1;
  for (let rows = 1; rows <= 2; rows++) {
    const per = Math.ceil(n / rows);
    if (per > MAX_PER_ROW) continue;
    const w = Math.min(MAX_W, (width - 2 * SIDE - GAP * (per - 1)) / per);
    const rowH = (areaH - ROW_GAP * (rows - 1)) / rows;
    const unit = Math.min(MAX_UNIT, Math.floor((rowH - HEAD - 2 * PAD) / cap), Math.floor((w - 2 * PAD) * UNIT_ASPECT));
    const score = Math.min(w - 2 * PAD, unit * HEIGHT_WEIGHT);
    if (score > bestScore + ARRANGEMENT_MARGIN) {
      bestRows = rows;
      bestW = w;
      bestUnit = unit;
      bestScore = score;
    }
  }
  const rows = bestRows;
  const w = bestW;
  const unit = bestUnit;
  const slotH = cap * unit + 2 * PAD;
  const cellH = HEAD + slotH;
  const blockH = rows * cellH + (rows - 1) * ROW_GAP;
  const top = TOP + Math.max(0, (areaH - blockH) * BLOCK_RISE);
  const x = new Float32Array(MAX_COLUMNS);
  const y = new Float32Array(MAX_COLUMNS);
  let i = 0;
  for (let r = 0; r < rows; r++) {
    const inRow = Math.floor(n / rows) + (r < n % rows ? 1 : 0);
    const rowW = inRow * w + (inRow - 1) * GAP;
    const left = (width - rowW) / 2;
    for (let c = 0; c < inRow; c++, i++) {
      x[i] = left + c * (w + GAP);
      y[i] = top + r * (cellH + ROW_GAP) + HEAD;
    }
  }
  return { rows, w, unit, slotH, x, y, barY, msgY: barY - MSG_H / 2 };
}
