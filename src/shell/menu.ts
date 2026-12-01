import { games } from "../games";
import { el } from "./dom";
import { getBest } from "./storage";
import { bestKey, type GameDef } from "./types";
import { currentVersion, installUpdate, justUpdated, watchUpdates } from "./update";

const updatedThisLaunch = justUpdated();
let updatedNoteSeen = false;

/** Shows the game menu. Returns a function to call when leaving it. */
export function showMenu(
  root: HTMLElement,
  onPick: (game: GameDef) => void,
  onSettings: () => void,
): () => void {
  const screen = el("main", "menu");

  const header = el("header", "menu-header");
  header.append(el("h1", "menu-title", "All The Phone Games"));
  header.append(el("p", "menu-sub", "Pick one. Play a bit. Put it down."));
  screen.append(header);

  const banner = el("button", "update");
  banner.type = "button";
  banner.hidden = true;
  let bannerAction: () => void = onSettings;
  banner.addEventListener("click", () => bannerAction());
  screen.append(banner);

  const stop = watchUpdates((state) => {
    bannerAction = onSettings;
    banner.hidden = false;
    switch (state.phase) {
      case "available":
        banner.textContent = `Version ${state.update.version} is out. Tap to update.`;
        break;
      case "downloading":
        banner.textContent = `Downloading version ${state.update.version}…`;
        break;
      case "ready":
        banner.textContent = `Version ${state.update.version} is ready. Tap to install.`;
        bannerAction = () => {
          onSettings();
          void installUpdate();
        };
        break;
      case "installing":
        banner.textContent = `Installing version ${state.update.version}…`;
        break;
      default:
        if (updatedThisLaunch && !updatedNoteSeen) {
          banner.textContent = `Updated to ${currentVersion}. Tap to see what's new.`;
          bannerAction = () => {
            updatedNoteSeen = true;
            onSettings();
          };
        } else {
          banner.hidden = true;
        }
    }
  });

  const list = el("div", "menu-list");
  for (const game of games) {
    const card = el("button", "card");
    card.type = "button";
    card.style.setProperty("--accent", game.color);
    const text = el("span", "card-text");
    text.append(el("span", "card-name", game.name), el("span", "card-tagline", game.tagline));
    // A game with modes shows one best per mode.
    const bests = game.modes
      ? game.modes
          .map((mode) => ({ label: mode.name, best: getBest(bestKey(game, mode.id)) }))
          .filter((entry) => entry.best > 0)
          .map((entry) => `${entry.label} ${entry.best}`)
      : getBest(game.id) > 0
        ? [`Best ${getBest(game.id)}`]
        : [];
    const bestEl = el("span", "card-best");
    for (const line of bests.length > 0 ? bests : ["New"]) bestEl.append(el("span", "", line));
    card.append(text, bestEl);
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
  return stop;
}
