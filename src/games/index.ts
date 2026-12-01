import type { GameDef } from "../shell/types";
import { colourSort } from "./colour-sort.ts";
import { holdTheLine } from "./hold-the-line.ts";
import { laneDodger } from "./lane-dodger.ts";
import { squadRush } from "./squad-rush.ts";
import { stackTower } from "./stack-tower.ts";

/** Every game in the collection, in menu order. Add new games here. */
export const games: GameDef[] = [stackTower, laneDodger, squadRush, holdTheLine, colourSort];
