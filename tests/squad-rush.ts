// Balance check for Squad Rush.
//
// Plays the game headlessly with scripted players, from fixed seeds, and
// checks that how long they last stays inside the intended bands. Run it with
// `npm test`; add `--report` to print the full table when tuning.
//
// The bots are not people. They react on a fixed delay and move at a capped
// speed, which is steadier than a thumb, so read the numbers as an ordering
// (idle < careless < attentive) rather than as what a player will score.

import { createSquadRush } from "../src/games/squad-rush.ts";
import { checker, measureScripted, type FingerPolicy } from "./support/harness.ts";

const WIDTH = 390;
const RUNS = 12;

// The finger drags the squad, so a policy returns where the squad should be
// and the harness turns that into a drag.

type RushView = ReturnType<ReturnType<typeof createSquadRush>["peek"]>;

function rushPolicy(kind: "idle" | "sweep" | "shooter" | "attentive"): FingerPolicy<RushView> {
  return (view) => {
    if (kind === "idle") return null;
    // The drag is relative, so aim the finger by the squad's offset from where it should be.
    const steer = (target: number) => WIDTH / 2 + (target - view.squadX) * 4;
    if (kind === "sweep") return steer(WIDTH / 2 + Math.sin(view.time * 1.3) * 150);

    const nearestFoe = view.foes.reduce<RushView["foes"][number] | null>((best, foe) => (!best || foe.y > best.y ? foe : best), null);
    if (kind === "shooter") return steer(nearestFoe ? nearestFoe.x : view.squadX);

    const gate = view.gates.find((candidate) => view.squadY - candidate.y < 260);
    if (gate) return steer(gate.amounts[0] >= gate.amounts[1] ? WIDTH * 0.25 : WIDTH * 0.75);
    const block = view.blocks[0];
    if (block) {
      // Give up on a block that will not break in time and step out of its way.
      const hopeless = view.squadY - block.y < 150 && block.hp > view.units * 4;
      const centre = block.x + block.w / 2;
      return steer(hopeless ? WIDTH - centre : centre);
    }
    return steer(nearestFoe ? nearestFoe.x : view.squadX);
  };
}

const human = { reaction: 0.25, speed: 500, limit: 600 };
const slow = { reaction: 0.4, speed: 300, limit: 600 };

const idle = await measureScripted("Squad Rush, idle", createSquadRush, rushPolicy("idle"), human, RUNS);
const sweep = await measureScripted("Squad Rush, sweeping", createSquadRush, rushPolicy("sweep"), human, RUNS);
const shooter = await measureScripted("Squad Rush, shooter", createSquadRush, rushPolicy("shooter"), slow, RUNS);
const attentive = await measureScripted("Squad Rush, attentive", createSquadRush, rushPolicy("attentive"), human, RUNS);

const check = checker("Squad Rush balance check");
// Doing nothing loses quickly.
check.between("Squad Rush idle survival", idle.median, 8, 40);
// An attentive player gets a run of a few minutes, not seconds and not forever.
check.between("Squad Rush attentive survival", attentive.median, 100, 330);
// Paying attention has to beat not paying attention.
check.require("Squad Rush: attentive play barely beats sweeping", attentive.median >= sweep.median * 1.3);
check.require("Squad Rush: shooting does worse than idling", shooter.median >= idle.median);
check.finish(`Squad Rush balance check passed (${RUNS} seeded runs per player).`);
