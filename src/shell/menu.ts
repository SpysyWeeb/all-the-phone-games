import { games } from "../games";
import { el } from "./dom";
import { getBest } from "./storage";
import type { GameDef } from "./types";
import { checkForUpdate, currentVersion } from "./update";

export function showMenu(
  root: HTMLElement,
  onPick: (game: GameDef) => void,
  onSettings: () => void,
): void {
  const screen = el("main", "menu");

  const header = el("header", "menu-header");
  header.append(el("h1", "menu-title", "All The Phone Games"));
  header.append(el("p", "menu-sub", "Pick one. Play a bit. Put it down."));
  screen.append(header);

  checkForUpdate().then(
    (update) => {
      if (!update) return;
      const banner = el("button", "update", `Version ${update.version} is out. Tap to update.`);
      banner.type = "button";
      banner.addEventListener("click", onSettings);
      header.after(banner);
    },
    () => {
      // Offline: no banner. Settings shows the failure if the player looks.
    },
  );

  const list = el("div", "menu-list");
  for (const game of games) {
    const card = el("button", "card");
    card.type = "button";
    card.style.setProperty("--accent", game.color);
    const text = el("span", "card-text");
    text.append(el("span", "card-name", game.name), el("span", "card-tagline", game.tagline));
    const best = getBest(game.id);
    card.append(text, el("span", "card-best", best > 0 ? `Best ${best}` : "New"));
    card.addEventListener("click", () => onPick(game));
    list.append(card);
  }
  screen.append(list);

  const settings = el("button", "toggle", "Settings");
  settings.type = "button";
  settings.addEventListener("click", onSettings);
  const footer = el("footer", "menu-footer");
  footer.append(settings, el("span", "menu-version", `v${currentVersion}`));
  screen.append(footer);

  root.replaceChildren(screen);
}
