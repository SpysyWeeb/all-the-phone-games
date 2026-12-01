import type { GameDef } from "../shell/types";
import { laneDodger } from "./lane-dodger";
import { squadRush } from "./squad-rush";
import { stackTower } from "./stack-tower";

/** Every game in the collection, in menu order. Add new games here. */
export const games: GameDef[] = [stackTower, laneDodger, squadRush];
