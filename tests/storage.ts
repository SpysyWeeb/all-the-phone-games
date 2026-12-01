// Test for the shell's saved values (src/shell/storage.ts), with a stand-in
// for the browser's localStorage.
//
// Proves: a game's kept value comes back as it was kept; nothing kept reads as
// null; a corrupt value reads as null; storage that throws never throws to the
// caller; undefined is kept as null; one game's value never touches another
// game's value or any best score; and the best score works as before.

import type { GameDef } from "../src/shell/types.ts";
import { checker } from "./support/harness.ts";

const check = checker("Storage test");

/** A stand-in for localStorage; `broken` makes every call throw. */
class FakeStorage {
  items = new Map<string, string>();
  broken = false;
  writes = 0;
  getItem(key: string): string | null {
    if (this.broken) throw new Error("storage blocked");
    return this.items.has(key) ? this.items.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.broken) throw new Error("quota exceeded");
    this.writes++;
    this.items.set(key, String(value));
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

const store = new FakeStorage();
(globalThis as unknown as { localStorage: FakeStorage }).localStorage = store;
const { getBest, getSave, putSave, submitScore } = await import("../src/shell/storage.ts");

// Round trip.
const value = { v: 1, gen: 1, level: 23, fp: "0a1b2c3d", ops: [17, 33, 255, 2] };
putSave("colour-sort", value);
check.require("a kept value comes back as it was kept", JSON.stringify(getSave("colour-sort")) === JSON.stringify(value));
check.require("it is kept under atpg:save:<id>", store.items.has("atpg:save:colour-sort"));

// Nothing kept.
check.require("nothing kept reads as null", getSave("never-saved") === null);

// Corrupt JSON.
store.items.set("atpg:save:colour-sort", "{not json");
check.require("a corrupt value reads as null", getSave("colour-sort") === null);

// undefined is kept as null; null forgets.
putSave("colour-sort", undefined);
check.require("undefined is kept as null", store.items.get("atpg:save:colour-sort") === "null" && getSave("colour-sort") === null);

// One game's value never touches another's or any best.
store.items.clear();
store.items.set("atpg:best:colour-sort", "12");
store.items.set("atpg:best:stack-tower", "40");
store.items.set("atpg:save:other-game", JSON.stringify({ level: 3 }));
putSave("colour-sort", { level: 5 });
check.require("another game's kept value is untouched", store.items.get("atpg:save:other-game") === JSON.stringify({ level: 3 }));
check.require("best scores are untouched by a save", getBest("colour-sort") === 12 && getBest("stack-tower") === 40);
check.require("a save is not a best", getBest("other-game") === 0);
// A first save of a game that has no best yet leaves its best at 0.
putSave("first-time", { level: 1, ops: [] });
check.require("a first save of a game with no best leaves its best at 0", getBest("first-time") === 0 && !store.items.has("atpg:best:first-time"));
store.items.delete("atpg:save:first-time");
check.require("exactly the save key was added", [...store.items.keys()].sort().join() === "atpg:best:colour-sort,atpg:best:stack-tower,atpg:save:colour-sort,atpg:save:other-game");

// The best works as before, and does not touch saves.
check.require("a lower best is not kept", submitScore("colour-sort", 11) === false && getBest("colour-sort") === 12);
check.require("a higher best is kept", submitScore("colour-sort", 13) === true && getBest("colour-sort") === 13);
check.require("the save is untouched by a best", JSON.stringify(getSave("colour-sort")) === JSON.stringify({ level: 5 }));

// Storage that throws.
store.broken = true;
let threw = false;
try {
  putSave("colour-sort", { level: 9 });
  check.require("blocked storage reads as null", getSave("colour-sort") === null);
  check.require("blocked storage reads the best as 0", getBest("colour-sort") === 0);
} catch {
  threw = true;
}
check.require("storage that throws never throws to the game", !threw);
store.broken = false;
check.require("a failed write keeps the old value", JSON.stringify(getSave("colour-sort")) === JSON.stringify({ level: 5 }));

// A menu preview can neither read nor write what a player has kept (direction 8):
// a probe game staged exactly as the menu stages a tile, with a save and a best
// already in storage, sees nothing and changes nothing.
{
  const probeStore = new FakeStorage();
  let reads = 0;
  const counting = {
    getItem(key: string) {
      reads++;
      return probeStore.getItem(key);
    },
    setItem(key: string, value: string) {
      probeStore.setItem(key, value);
    },
    removeItem(key: string) {
      probeStore.writes++;
      probeStore.removeItem(key);
    },
  };
  const keptSave = JSON.stringify({ v: 1, level: 30, ops: [1, 2] });
  probeStore.items.set("atpg:save:probe", keptSave);
  probeStore.items.set("atpg:best:probe", "12");
  (globalThis as unknown as { localStorage: unknown }).localStorage = counting;
  const { stagePreview } = await import("../src/shell/preview.ts");
  const seen: { saved?: unknown; best?: number } = {};
  const probe: GameDef = {
    id: "probe",
    name: "Probe",
    tagline: "",
    color: "#ffffff",
    create(env) {
      seen.saved = env.saved;
      seen.best = env.best;
      env.save({ level: 99, ops: [] });
      env.submitBest(99);
      return { update() {}, render() {} };
    },
    preview(player) {
      player.wait(0.1);
    },
  };
  let staged = false;
  try {
    stagePreview(probe);
    staged = true;
  } catch {
    staged = false;
  }
  check.require("a preview with a probe game runs", staged);
  check.require(`a preview is given no save (got ${JSON.stringify(seen.saved)})`, seen.saved === null);
  check.require(`a preview is given best 0 (got ${seen.best})`, seen.best === 0);
  check.require(`a preview reads nothing from storage (${reads} reads)`, reads === 0);
  check.require(`a preview writes nothing to storage (${probeStore.writes} writes)`, probeStore.writes === 0);
  check.require(
    "a preview leaves the kept save and best as they were",
    probeStore.items.get("atpg:save:probe") === keptSave && probeStore.items.get("atpg:best:probe") === "12" && probeStore.items.size === 2,
  );
  (globalThis as unknown as { localStorage: unknown }).localStorage = store;
}

// No localStorage at all.
delete (globalThis as unknown as { localStorage?: FakeStorage }).localStorage;
let threwMissing = false;
try {
  putSave("colour-sort", { level: 1 });
  check.require("no storage at all reads as null", getSave("colour-sort") === null);
} catch {
  threwMissing = true;
}
check.require("no storage at all never throws", !threwMissing);

check.finish("Storage test passed.");
