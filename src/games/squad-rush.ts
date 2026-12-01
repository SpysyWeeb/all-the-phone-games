import type { GameDef } from "../shell/types";
import { createEndless } from "./squad-endless";
import { createWaves } from "./squad-waves";

export const squadRush: GameDef = {
  id: "squad-rush",
  name: "Squad Rush",
  tagline: "Two ways to hold off an army.",
  color: "#ffd166",
  modes: [
    { id: "endless", name: "Endless", tagline: "Shoot your way through for as long as you can." },
    { id: "waves", name: "Waves", tagline: "Deploy soldiers, multiply them, break the bases." },
  ],
  create: (env, mode) => (mode === "waves" ? createWaves(env) : createEndless(env)),
};
