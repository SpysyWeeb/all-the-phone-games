// Balance check for Hold the Line.
//
// Plays the game headlessly with scripted players, from fixed seeds, and
// checks that how long they last stays inside the intended bands. Run it with
// `npm test`; add `--report` to print the full table when tuning.
//
// The bots are not people. They react on a fixed delay and move at a capped
// speed, which is steadier than a thumb, so read the numbers as an ordering
// (idle < careless < attentive) rather than as what a player will score.

import { createHoldTheLine } from "../src/games/hold-the-line.ts";
import { checker, measureScripted, type FingerPolicy } from "./support/harness.ts";

const WIDTH = 390;
const RUNS = 12;

// The finger position is the aim.

type LineView = ReturnType<ReturnType<typeof createHoldTheLine>["peek"]>;

function linePolicy(kind: "idle" | "parked" | "gates" | "attentive"): FingerPolicy<LineView> {
  return (view) => {
    if (kind === "idle") return null;
    if (kind === "parked") return WIDTH / 2;
    const base = view.bases[0];
    if (!base) return WIDTH / 2;
    // Aim through a gate standing in front of the base, if there is one.
    const gate = view.gates.find((candidate) => Math.abs(candidate.x + candidate.w / 2 - base.x) < base.halfWidth + candidate.w / 2);
    const attack = gate ? Math.max(base.x - base.halfWidth, Math.min(base.x + base.halfWidth, gate.x + gate.w / 2)) : base.x;
    if (kind === "gates") return attack;
    // Break off to stop an enemy that is getting close to the line.
    const threat = view.enemies.filter((enemy) => enemy.y > view.lineY * 0.6).sort((a, b) => b.y - a.y)[0];
    return threat ? threat.x : attack;
  };
}

const human = { reaction: 0.25, speed: 500, limit: 600 };
const slow = { reaction: 0.4, speed: 300, limit: 600 };

const idle = await measureScripted("Hold the Line, idle", createHoldTheLine, linePolicy("idle"), human, RUNS);
const parked = await measureScripted("Hold the Line, parked", createHoldTheLine, linePolicy("parked"), human, RUNS);
const gates = await measureScripted("Hold the Line, gates only", createHoldTheLine, linePolicy("gates"), slow, RUNS);
const attentive = await measureScripted("Hold the Line, attentive", createHoldTheLine, linePolicy("attentive"), human, RUNS);

const check = checker("Hold the Line balance check");
// Doing nothing loses quickly.
check.between("Hold the Line idle survival", idle.median, 15, 60);
// An attentive player gets a run of a few minutes, not seconds and not forever.
check.between("Hold the Line attentive survival", attentive.median, 100, 330);
// Paying attention has to beat not paying attention.
check.require("Hold the Line: attentive play barely beats a parked thumb", attentive.score >= parked.score * 1.5);
check.require("Hold the Line: aiming at gates does worse than a parked thumb", gates.score >= parked.score);
check.finish(`Hold the Line balance check passed (${RUNS} seeded runs per player).`);
