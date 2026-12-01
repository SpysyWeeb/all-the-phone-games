// How Squad Rush looks: colours, sizes, the shot ladder, the hint lines and
// the small glyphs drawn on boxes. Nothing here changes a rule; the rules are
// in squad-rush-rules.ts. Colours come from the palette in src/style.css.

import type { LaneRole, Reward } from "./squad-rush-rules.ts";

// ---- The road. Every pixel of it is filled once with an opaque flat colour: the browser frame is paint-bound,
// and a gradient or a translucent layer over the whole road cost more than everything else drawn put together.

/** Behind the road. */
export const BACKDROP = "#0b0d13";
/** The ground below the line, where the lane floors end. */
export const GROUND_NEAR = "#1b1f2c";
/**
 * Lane floors by role: [another lane, the squad's lane]. Each is the role's tint (recruit #4cc2ff, swarm #ff6b8b,
 * vault #ffd166) at 0.1 or 0.2 over the ground's middle colour rgb(22.5,25.5,36.5), worked out in advance so no
 * blending is needed. The vault's unlit floor is its tint at 0.16 instead, warmed a little: at 0.1 it read as
 * plain grey.
 */
export const FLOOR: Record<LaneRole, readonly [string, string]> = {
  recruit: ["rgb(28,42,58)", "rgb(33,59,80)"],
  swarm: ["rgb(46,34,47)", "rgb(69,42,57)"],
  vault: ["rgb(62,55,42)", "rgb(69,62,50)"],
};
/** A crowd's body: rgb(214,90,120) at 0.45 over the floor of the lane it stands in, by role and lit, also opaque. */
export const BODY: Record<LaneRole, readonly [string, string]> = {
  recruit: ["rgb(112,64,86)", "rgb(115,73,98)"],
  swarm: ["rgb(121,59,80)", "rgb(134,63,85)"],
  vault: ["rgb(121,65,78)", "rgb(134,75,81)"],
};
/** The ground's scrolling cross lines, the two road edges, the lane dividers and the seam between stretches. */
export const CROSS_LINE = "rgba(255,255,255,0.06)";
export const ROAD_EDGE = "rgba(255,255,255,0.16)";
export const DIVIDER = "rgba(255,255,255,0.18)";
export const SEAM = "rgba(242,244,248,0.7)";
/** The squad's line: red while any crowd's front is past LINE_RED of the field. */
export const LINE_CALM = "rgba(255,255,255,0.35)";
export const LINE_RED = 0.75;

// ---- Palette.

export const TEXT = "#f2f4f8";
export const BLUE = "#4cc2ff";
export const PINK = "#ff6b8b";
export const GOLD = "#ffd166";
export const GREEN = "#7ee787";
/** Label backings. */
export const PANEL = "rgba(11,13,19,0.8)";
export const CHIP = "rgba(11,13,19,0.85)";
export const FLOATER_PANEL = "rgba(11,13,19,0.7)";

// ---- Things on the road.

/** Pad plates: top and front edge; dimmed while a crowd at the line tramples every other pad (first stretch). */
export const PAD_TOP = "#2f6f92";
export const PAD_EDGE = BLUE;
export const PAD_TOP_TRAMPLED = "#2b4253";
export const PAD_EDGE_TRAMPLED = "#3f6a82";
/** Crowd figures: rows behind the front, and the two front rows. */
export const CROWD_BACK = "#d65a78";
export const CROWD_FRONT = PINK;
/** The crowd body's row lines, which march with the ground. */
export const CROWD_ROWS_LINE = "rgba(255,107,139,0.55)";
/** The Colossus, and any target under fire, flashing. */
export const COLOSSUS = "#d9365e";
export const FLASH = "#ffd0da";
/** Box faces [front, top]: crate, vault, and either one flashing under fire (the released game's block colours). */
export const CRATE_FACES = ["#8a6a1f", "#b88f2e"] as const;
export const VAULT_FACES = ["#6e5419", "#a07c27"] as const;
export const LIT_FACES = ["#b08a2c", "#dcb24a"] as const;
/** Rally gates: released, and towed behind a vault (dimmer, but its number is drawn at full strength). */
export const GATE_FILL = "rgba(46,120,70,0.92)";
export const TOWED_GATE_FILL = "rgba(46,120,70,0.7)";
export const TOWED_GATE_STROKE = "rgba(126,231,135,0.5)";
/** Shards by tone: 0 enemy, 1 soldier, 2 gold. */
export const SHARD_COLOURS = [FLASH, "#9aa3b5", GOLD] as const;
export const SQUAD_SHADOW = "rgba(0,0,0,0.35)";

/** Box depths on the road, as fractions of FIELD, and heights in px at scale 1. */
export const CRATE_DEPTH = 0.05;
export const VAULT_DEPTH = 0.08;
export const CRATE_TALL = 42;
export const VAULT_TALL = 66;
/** Box widths as fractions of a lane. */
export const CRATE_WIDE = 0.6;
export const VAULT_WIDE = 0.86;
/** Gate heights passed to drawGate: a released gate, and one waiting behind its vault (tall enough to show over it). */
export const GATE_TALL = 70;
export const TOWED_GATE_TALL = 135;
/** Gates are this share of a lane wide. */
export const GATE_WIDE = 0.8;
/** Pad plates: this share of a lane wide, inset this share from the lane's left edge (centred), this share of the
 * gap between pads deep, raised this many px. */
export const PAD_WIDE = 0.76;
export const PAD_INSET = 0.12;
export const PAD_DEEP = 0.7;
export const PAD_RAISE = 4;
/** Crowd figures drawn per crowd, at most (one count per crowd is simulated; this is only the picture). */
export const CROWD_COLS = 6;
export const CROWD_ROWS = 5;
/** Distance between crowd figure rows, as a fraction of FIELD. */
export const CROWD_ROW_GAP = 0.03;
/** Soldiers drawn at most; the head count shows the rest. */
export const SHOWN_SOLDIERS = 60;
/** Radius of a drawn soldier and a crowd figure, and the Colossus, in px at scale 1. */
export const SOLDIER_R = 4.2;
export const FIGURE_R = 8;
export const COLOSSUS_R = 26;
/** Width of the Colossus's health bar, in screen px, and of the dark space to its right that holds its number. */
export const BAR_WIDE = 84;
export const BAR_NUMBER_WIDE = 40;
/** The bar and its backing keep this far (px) inside the screen's sides. */
export const BAR_EDGE = 4;
/** Shards thrown by: a soldier lost (at most this many per loss), an enemy killed (per frame), a box broken, a Colossus killed. */
export const SHARDS_PER_LOSS = 4;
export const SHARDS_PER_KILLS = 2;
export const SHARDS_PER_BOX = 8;
export const SHARDS_PER_COLOSSUS = 10;
/** Tracers per second: min(TRACER_RATE_MAX, (TRACER_RATE_BASE + TRACER_RATE_PER_SOLDIER * soldiers) * faster fire). */
export const TRACER_RATE_BASE = 16;
export const TRACER_RATE_PER_SOLDIER = 0.4;
export const TRACER_RATE_MAX = 40;
/**
 * Each tracer is a burst of 2 + floor(soldiers / BURST_SOLDIERS) rounds, at most BURST_MAX (2 for a squad under 40, 3
 * from 40, 4 from 80, 5 from 120, 6 from 160, 7 from 200), so the volley keeps growing with the squad past the tracer
 * rate's cap without more lines to draw: a burst is one line drawn with a dash pattern. Its rounds are BURST_ROUND of
 * the shot's length (SHOT_LOOK) long and follow each other every BURST_SPACING of it.
 */
export const BURST_SOLDIERS = 40;
export const BURST_MAX = 7;
export const BURST_ROUND = 0.6;
export const BURST_SPACING = 1.2;
/** Rounds in a burst fired by a squad of `soldiers`. */
export function burstRounds(soldiers: number): number {
  return Math.min(BURST_MAX, 2 + Math.floor(soldiers / BURST_SOLDIERS));
}
/** A pad's "+1" is kept clear of shots: they are not drawn within this many px of the text (half its size each way, plus this). */
export const PAD_LABEL_CLEAR = 5;
/**
 * A walking Colossus's bar moves off any label it would cover (a box's price or reward mark, a gate's number, a pad's
 * "+1"): sideways (keeping the bar over the diamond and on screen) or up or down (never below the diamond's lowest
 * point), whichever moves it least, keeping BAR_CLEAR px from the label; a move up counts BAR_UP_COST times its size.
 * A moved bar never goes higher than HUD_BOTTOM (screen px), where the pause button and the score sit; with no clear
 * place in reach it stays where it was.
 */
export const BAR_CLEAR = 3;
export const BAR_UP_COST = 1.5;
export const HUD_BOTTOM = 58;
/**
 * Where tracers stop, as fractions of FIELD: short of a locked Colossus (TRACER_STOP_RACE), or TRACER_STOP_SHORT
 * before their target (whose depth counts at most TRACER_STOP_NEAR), so damage never shows before the shot arrives.
 */
export const TRACER_STOP_RACE = 0.8;
export const TRACER_STOP_NEAR = 0.85;
export const TRACER_STOP_SHORT = 0.06;
/** The squad's shadow: an ellipse this many reaches wide and tall. */
export const SHADOW_WIDE = 1.1;
export const SHADOW_TALL = 0.45;
/** The head-count pill: its centre this far below the squad (plus 0.6 reach), its height, and its width for up to four characters, plus HEAD_PILL_PER_CHAR per extra one ("300 MAX"). */
export const HEAD_PILL_BELOW = 22;
export const HEAD_PILL_TALL = 26;
export const HEAD_PILL_WIDE = 56;
export const HEAD_PILL_PER_CHAR = 12;
/** The red -N/s drain readout sits this far under the head count. */
export const DRAIN_BELOW = 24;
/**
 * The event line (toast) sits TOAST_ABOVE above the bottom of the screen and the hint line HINT_ABOVE above it. On a
 * short screen they move down so that the toast is TEXT_CLEAR below the lowest of the head count and its drain readout
 * (which is TEXT_CLEAR tall below its centre) and the hint HINT_CLEAR below the toast (or the readout), but never
 * lower than TOAST_LOWEST and HINT_LOWEST above the bottom.
 */
export const TOAST_ABOVE = 44;
export const HINT_ABOVE = 18;
export const TEXT_CLEAR = 9;
export const HINT_CLEAR = 17;
export const TOAST_LOWEST = 26;
export const HINT_LOWEST = 9;
/** A crowd's count pill and a floater pill: width and height. */
export const SMALL_PILL_WIDE = 40;
export const SMALL_PILL_TALL = 20;
/** Floaters sit this far to the side of the head count; gains start FLOAT_UP above it and rise, losses start FLOAT_DOWN below and sink (px/s). */
export const FLOAT_SIDE = 60;
export const FLOAT_UP = 14;
export const FLOAT_DOWN = 10;
export const FLOAT_RISE = 30;
export const FLOAT_SINK = 16;
/** A crowd pill moved off a Colossus bar goes above it only if its top stays below this (screen px, clear of the HUD); else just below the bar. */
export const PILL_TOP_MIN = 64;

// ---- Shots. Tracers start at individual soldiers and fly up the lane; damage is hit-scan.

/** World px per second a tracer flies. */
export const TRACER_SPEED = 1600;
/** Shot look per weapon level 1..5: core colour and width, halo colour and width (0 = none), length in world units. */
export const SHOT_LOOK = [
  { core: "#d4f1ff", width: 3.25, halo: "", haloWidth: 0, length: 18 },
  { core: GREEN, width: 3.5, halo: "", haloWidth: 0, length: 20 },
  { core: GOLD, width: 3, halo: "rgba(255,209,102,0.3)", haloWidth: 6, length: 20 },
  { core: "#ffffff", width: 3.5, halo: "rgba(76,194,255,0.4)", haloWidth: 8, length: 24 },
  { core: "#ffffff", width: 4.5, halo: "rgba(255,209,102,0.45)", haloWidth: 10, length: 30 },
] as const;
/** Each heavier-shots crate widens the shots by this many px, counted for at most HEAVIER_SHOWN crates. */
export const HEAVIER_WIDTH = 0.25;
export const HEAVIER_SHOWN = 4;

// ---- Words.

/** Hint lines, one at a time, each for HINT_SECONDS from the start of the run; none after the opening. */
export const HINTS = ["Drag left or right to change lanes.", "Keep the pink crowd off your line.", "Stand on blue pads to add soldiers.", "Shoot gold boxes for what they show."] as const;
export const HINT_SECONDS = 8;
/** Shown in place of the pads hint while the opening crowd stands at the line and the pads are dim (trampled). */
export const TRAMPLE_HINT = "Shoot the pink crowd back to free the pads.";
/** Text on a vault's chip: the weapon level it gives (index = that level), or the doubled rally once at level 5. */
export const LEVEL_TEXT = ["", "", "LV2", "LV3", "LV4", "LV5"] as const;
export const RALLY_TEXT = "x2";

// ---- Feedback timings, in seconds.

/** An event line ("Colossus down!") stays this long and fades over its last second. */
export const TOAST_SECONDS = 1.6;
/** The squad flashes white for HURT_SECONDS when it loses soldiers, at most once every HURT_EVERY. */
export const HURT_SECONDS = 0.15;
export const HURT_EVERY = 0.5;
/** After any buzz, light buzzes are skipped for this long (a heavy one always plays). */
export const BUZZ_COOLDOWN = 0.25;
/** A +N or −N pill beside the head count lives this long, and fades over the last FLOATER_FADE. */
export const FLOATER_LIFE = 0.9;
export const FLOATER_FADE = 0.4;
/** A pill adds new gains or losses for this long, then starts counting again, so it tells the same story as the -N/s readout. */
export const FLOATER_MERGE = 1;
/** A shard lives this long. */
export const SHARD_LIFE = 0.5;
/** A target under fire flashes for FLICKER_ON once its flash timer has fallen to FLICKER_OFF (about four times a second). */
export const FLICKER_ON = 0.06;
export const FLICKER_OFF = -0.2;

// ---- Text.

/** Font strings for 0..48 px in weights 600, 700 and 800, built once so drawing makes no strings. */
export const FONTS: Record<number, string[]> = { 600: [], 700: [], 800: [] };
for (const weight of [600, 700, 800]) for (let px = 0; px <= 48; px++) FONTS[weight]![px] = `${weight} ${px}px system-ui, sans-serif`;
/** No text is drawn under 12 px, so prices and pad labels stay readable at the far end of the road. */
export const FONT_MIN = 12;
export const FONT_MAX = 48;

/** A fixed, repeatable scatter in [0, 1) for drawing only (tracer sources, shard spread, crowd jitter); never used for rules. */
export function scatter(index: number): number {
  const v = Math.sin(index * 12.9898) * 43758.5453;
  return v - Math.floor(v);
}

/** The colour of a crate's reward glyph: blue dots for recruits, green chevrons for faster fire, a gold disc for heavier shots. */
export function glyphColour(reward: Reward): string {
  return reward === "recruits" ? BLUE : reward === "rate" ? GREEN : GOLD;
}

/** Adds a crate's reward glyph, `size` px tall and centred on (cx, cy), to the current path. */
export function traceGlyph(ctx: CanvasRenderingContext2D, reward: Reward, cx: number, cy: number, size: number): void {
  if (reward === "recruits") {
    // Three soldiers: one dot over two.
    const r = size * 0.27;
    ctx.moveTo(cx + r, cy - size / 2 + r);
    ctx.arc(cx, cy - size / 2 + r, r, 0, Math.PI * 2);
    for (let dot = -1; dot <= 1; dot += 2) {
      ctx.moveTo(cx + dot * r * 1.15 + r, cy + size / 2 - r);
      ctx.arc(cx + dot * r * 1.15, cy + size / 2 - r, r, 0, Math.PI * 2);
    }
  } else if (reward === "rate") {
    // Two chevrons pointing up, on a grid 13 units tall.
    const u = size / 13;
    const gy = cy - 2.5 * u;
    for (let row = 0; row < 2; row++) {
      const dy = row === 0 ? -4 : 3;
      ctx.moveTo(cx - 8 * u, gy + (dy + 4) * u);
      ctx.lineTo(cx, gy + dy * u);
      ctx.lineTo(cx + 8 * u, gy + (dy + 4) * u);
      ctx.lineTo(cx + 8 * u, gy + (dy + 6) * u);
      ctx.lineTo(cx, gy + (dy + 2) * u);
      ctx.lineTo(cx - 8 * u, gy + (dy + 6) * u);
      ctx.closePath();
    }
  } else {
    // A heavy round.
    ctx.moveTo(cx + size / 2, cy);
    ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
  }
}
