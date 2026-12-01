// The rules of Squad Rush as numbers: every value that changes how a run plays,
// and the formulas that turn the run's clock into prices, crowd strength and
// Colossus strength. Nothing here draws or keeps state; squad-rush.ts runs the
// game with them and squad-rush-look.ts says how it looks.
//
// Distances are fractions of FIELD (the world distance from the far end of the
// road to the squad's line) and speeds fractions of FIELD per second, so a run
// plays the same in time on every screen size. Times are in seconds of play.

/** What a lane is doing for the current stretch. */
export type LaneRole = "recruit" | "swarm" | "vault";

/** What breaking a box gives: a crate's three cheap upgrades, or a vault's weapon level or doubled rally. */
export type Reward = "recruits" | "rate" | "power" | "level" | "rally";

// ---- The field.

/** The squad's line sits this far down the screen: FIELD = round(height * SQUAD_AT). */
export const SQUAD_AT = 0.76;
/** How small the far end of the road is drawn (passed to makeView; the shared default is 0.55). */
export const FAR_SCALE = 0.42;
/** Seconds the ground (pads, and the seam between stretches) takes to cross FIELD. */
export const TRAVEL = 5.5;
/** A squad on a lane boundary changes lane only this far (a fraction of a lane's width) past it. */
export const LANE_HYST = 0.06;
/**
 * Lane floors and fed crowds start this far behind the far end (a fraction of FIELD). That is still on screen, just
 * under the top bar (about 9 px down at 390x844, 43 px at 320x480): the floors end there, not past the screen's top.
 */
export const FAR_BEHIND = 0.35;

// ---- Stretches: the three roles are dealt to the lanes again on a fixed clock.

/** Length of the first stretch: a calm opening in one layout. */
export const FIRST_STRETCH = 36;
/** Length of every later stretch. */
export const STRETCH = 40;

/** The six ways to deal the three roles to lanes 0, 1 and 2; the opening deal is drawn from these. */
export const DEALS: readonly (readonly [LaneRole, LaneRole, LaneRole])[] = [
  ["recruit", "swarm", "vault"],
  ["vault", "swarm", "recruit"],
  ["swarm", "recruit", "vault"],
  ["vault", "recruit", "swarm"],
  ["swarm", "vault", "recruit"],
  ["recruit", "vault", "swarm"],
];

// ---- The squad and its weapon.

/** Soldiers at the start of a run. */
export const START_UNITS = 6;
/** The squad can never grow past this (gains above it are dropped and the count shows "MAX"). */
export const MAX_UNITS = 300;
/** Damage multiplier for weapon levels 1..5 (index = level - 1). */
export const LEVEL_MULT = [1, 1.35, 1.75, 2.2, 2.7] as const;
/** A crate's faster-fire or heavier-shots upgrade multiplies by 1 + STEP_BONUS / (1 + 0.5 * times already taken). */
export const STEP_BONUS = 0.1;
/** Seconds the squad must have stood in a lane before its fire lands there (no gain from shaking on a boundary). */
export const FIRE_DELAY = 0.15;
/** Seconds the squad must have stood in a lane before a pad or rally gate arriving there counts (no "dip in for one frame"). */
export const DWELL = 0.3;

// ---- The swarm: one crowd record per lane, fed from the far end of the current swarm lane.

/** Demand, the hit points per second the swarm brings: D(t) = 1 + DEMAND_K * (t / 30) ^ DEMAND_POW. */
export const DEMAND_K = 2.75;
export const DEMAND_POW = 3.5;
/**
 * Enemies per second fed into the swarm lane: r(t) = INFLOW_START + INFLOW_PER_MIN * t / 60, with no cap, except
 * in the opening: for the first INFLOW_OPEN_T seconds it rises in a straight line from INFLOW_OPEN to that, so the
 * first crowd reaches the line at about 20 s (a calm opening) rather than at about 15 s.
 */
export const INFLOW_START = 2.2;
export const INFLOW_PER_MIN = 0.6;
export const INFLOW_OPEN = 1.4;
export const INFLOW_OPEN_T = 20;
/**
 * The late surge, so that no squad, however strong, outlasts 6:00: from LATE_FROM seconds on the demand doubles every
 * LATE_DOUBLE seconds (no fire keeps up with it) and LATE_INFLOW * ((t - LATE_FROM) / 60)^2 more enemies a second
 * join the swarm, not counted in a lane's capacity, so they all press on the line. No played run reaches LATE_FROM
 * (the longest of every scripted player is under 4:00); it only bounds squads far stronger than play can build.
 */
export const LATE_FROM = 300;
export const LATE_DOUBLE = 4;
export const LATE_INFLOW = 40;
/** Enemies one lane holds from the far end to the line: C(t) = max(BUFFER_MIN, BUFFER_SECONDS * r(t)). */
export const BUFFER_SECONDS = 14;
export const BUFFER_MIN = 40;
/** Size of the crowd standing in the swarm lane at the start (a few, so the first frame shows the lane's role). */
export const SWARM_START = 3;
/** Seconds an unfed crowd's back edge takes to walk across FIELD towards the line. */
export const CROWD_WALK = 14;

// ---- The recruit lane.

/** Distance between +1 pads, as a fraction of FIELD (1 / (PAD_GAP * TRAVEL) = 1.515 pads per second). */
export const PAD_GAP = 0.12;
/**
 * In the first stretch only, while any crowd stands at the line, every other pad that reaches the squad is
 * trampled and gives nothing (the pads are drawn dim meanwhile). It is what makes a squad left on the pads lose
 * inside 40 s, so the rest of the opening can be gentle on a player who neglects a lane for a while or looks away
 * for 10 s. Trampling every pad was measured too: it made a 10 s lapse that starts as the crowd arrives fatal.
 */
export const OPENING_TRAMPLE = true;

// ---- The vault lane: crates, one vault a stretch, and rally gates, all rolling at one speed.

/** Speed of every vault-lane object, as a fraction of the ground's speed (12.2 s from the far end to the line). */
export const ITEM_SPEED = 0.45;
/** The first box of a stretch comes this many seconds in, then one every ITEM_GAP seconds. */
export const ITEM_FIRST = 2;
export const ITEM_GAP = 5;
/** Which of a stretch's box slots is the vault: slot 2 (12 s) in the first stretch, slot 4 (22 s) in later ones. */
export const FIRST_VAULT_SLOT = 2;
export const VAULT_SLOT = 4;
/** Prices (hit points) at the start of the run; both grow as (1 + t / PRICE_T) ^ PRICE_POW, so they stay reachable. */
export const CRATE_BASE = 14;
export const VAULT_BASE = 65;
/** The first stretch's vault is priced from this instead (49 at 12 s rather than 91), so a squad of 6-8 can break it. */
export const VAULT_FIRST_BASE = 35;
export const PRICE_T = 50;
export const PRICE_POW = 1.6;
/** A vault's rally gate adds round(RALLY_BASE + RALLY_PER_MIN * t / 60) soldiers, t at the vault's spawn. */
export const RALLY_BASE = 10;
export const RALLY_PER_MIN = 3;
/** A recruits crate adds round(RECRUITS_BASE + RECRUITS_PER_SEC * t) soldiers. */
export const RECRUITS_BASE = 3;
export const RECRUITS_PER_SEC = 0.02;
/**
 * An unbroken crate that reaches a squad in its lane takes max(min, ceil(share * squad)) soldiers, a vault
 * max(min, floor(share * squad)): never more than about 15% of the squad, one soldier for a small one.
 * Before LATE_FROM the second's budget (SECOND_LOSS_SHARE, 5%) is tighter than the vault's 15%, so until then it is
 * the second's budget that sets what a vault takes; and the frame's budget (FRAME_LOSS_SHARE) caps the vault's share at
 * all times. The crate's 8% does act before LATE_FROM (a ram the second's budget cannot pay is forgiven).
 */
export const CRATE_RAM = { share: 0.08, min: 1 } as const;
export const VAULT_RAM = { share: 0.15, min: 1 } as const;
/** A released rally gate stands this far (a fraction of FIELD) behind its vault's near face. */
export const GATE_BEHIND = 0.06;

// ---- The Colossus: one a stretch, walking down the swarm lane, then racing the squad.

/** Seconds into a stretch it spawns: 25 in the first stretch (it locks on at 33 s), 14 in later ones. */
export const BOSS_AT_FIRST = 25;
export const BOSS_AT = 14;
/** Seconds it takes to walk from the far end to the line, which is also its warning time. */
export const BOSS_WALK = 8;
/** Hit points: BOSS_HP_FIRST (the first) or BOSS_HP_BASE (later ones) + BOSS_HP_K * D(t) ^ BOSS_HP_POW. */
export const BOSS_HP_FIRST = 50;
export const BOSS_HP_BASE = 40;
export const BOSS_HP_K = 16;
export const BOSS_HP_POW = 0.85;
/** Soldiers per second it takes once locked on: BITE_FIRST for the first, BITE_BASE + BITE_PER_MIN * t / 60 later... */
export const BITE_FIRST = 1;
export const BITE_BASE = 2;
export const BITE_PER_MIN = 0.75;
/** ...times min(BITE_RACE_MAX, 1 + race / BITE_DOUBLE), race being the seconds since it locked on. */
export const BITE_DOUBLE = 8;
export const BITE_RACE_MAX = 1.3;

// ---- Losses.

/**
 * No single frame takes more than max(FRAME_LOSS_MIN, floor(FRAME_LOSS_SHARE * squad)) soldiers, from all causes together.
 * Before LATE_FROM the second's budget below (5%) is the tighter one, so this share can only decide anything from
 * LATE_FROM on (only boosted test squads get there), and even there no measured frame comes above two-thirds of it: it is
 * a safety net. The test checks the promise itself (no frame over max(3, 15%)) from the squad, on those runs too.
 */
export const FRAME_LOSS_SHARE = 0.15;
export const FRAME_LOSS_MIN = 3;
/**
 * Nor does any second take more than max(SECOND_LOSS_MIN, floor(SECOND_LOSS_SHARE * squad)), the squad counted as it
 * was a second ago: the end of a run is a slide over many seconds that the player sees coming, never a big squad
 * gone in one or two. Losses over it wait, as with the frame's budget: a bite stays owed and enemies stay at the line.
 * It does not hold from LATE_FROM on, where the late surge must be free to end any squad.
 */
export const SECOND_LOSS_SHARE = 0.05;
export const SECOND_LOSS_MIN = 5;

// ---- Score: a kill-points total on the same scale as before the redesign, so saved bests stay real targets.

export const POINTS = { enemy: 1, crate: 5, vault: 20, boss: 25 } as const;

// ---- Formulas of the run's clock.

/** Hit points per second the swarm brings at time t. */
export function demandAt(t: number): number {
  return (1 + DEMAND_K * Math.pow(t / 30, DEMAND_POW)) * Math.pow(2, Math.max(0, t - LATE_FROM) / LATE_DOUBLE);
}

/** Enemies per second fed into the swarm lane at time t, without the late surge (which sets a lane's capacity). */
function baseInflowAt(t: number): number {
  return INFLOW_START + (INFLOW_PER_MIN * t) / 60 - (INFLOW_START - INFLOW_OPEN) * Math.max(0, 1 - t / INFLOW_OPEN_T);
}

/** Enemies per second fed into the swarm lane at time t. */
export function inflowAt(t: number): number {
  const late = Math.max(0, t - LATE_FROM) / 60;
  return baseInflowAt(t) + LATE_INFLOW * late * late;
}

/** Enemies one lane holds from the far end to the line at time t. */
export function capacityAt(t: number): number {
  return Math.max(BUFFER_MIN, BUFFER_SECONDS * baseInflowAt(t));
}

/** A box's price at time t, from its price at the start. */
export function priceAt(base: number, t: number): number {
  return base * Math.pow(1 + t / PRICE_T, PRICE_POW);
}

/** Hit points of the n-th Colossus (from 1) spawning at time t. */
export function bossHpAt(n: number, t: number): number {
  return (n === 1 ? BOSS_HP_FIRST : BOSS_HP_BASE) + BOSS_HP_K * Math.pow(demandAt(t), BOSS_HP_POW);
}

/** Soldiers per second the n-th Colossus takes at time t, `race` seconds after it locked on. */
export function biteAt(n: number, t: number, race: number): number {
  return (n === 1 ? BITE_FIRST : BITE_BASE + (BITE_PER_MIN * t) / 60) * Math.min(BITE_RACE_MAX, 1 + race / BITE_DOUBLE);
}

/** Half the squad's drawn width in world px; it keeps the squad on the road and sets how far its shots spread. */
export function reachOf(units: number): number {
  return 6 + 3 * Math.sqrt(Math.min(units, 150));
}

/** Soldiers an unbroken box takes from a squad of `units` standing in its lane (before the frame's loss budget). */
export function ramOf(kind: "crate" | "vault", units: number): number {
  return kind === "vault" ? Math.max(VAULT_RAM.min, Math.floor(units * VAULT_RAM.share)) : Math.max(CRATE_RAM.min, Math.ceil(units * CRATE_RAM.share));
}
