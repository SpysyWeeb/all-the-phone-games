import { games } from "../games";
import { el } from "./dom";
import { previewOf } from "./preview";
import { getBest, getSettings, saveSettings } from "./storage";
import type { GameDef } from "./types";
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
  const viewToggle = el("button", "view-toggle");
  viewToggle.type = "button";
  const strapline = el("div", "menu-strapline");
  strapline.append(el("p", "menu-sub", "Pick one. Play a bit. Put it down."), viewToggle);
  header.append(el("h1", "menu-title", "All The Phone Games"), strapline);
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

  // The games, as a grid of pictures or as a list. The same elements and
  // class names are used in both; only the container and the picture differ.
  const gamesBox = el("div", "");
  function showGames(): void {
    const layout = getSettings().layout;
    gamesBox.className = layout === "grid" ? "menu-grid" : "menu-list";
    viewToggle.textContent = layout === "grid" ? "List" : "Grid";
    viewToggle.setAttribute("aria-label", layout === "grid" ? "Show games as a list" : "Show games as a grid");
    gamesBox.replaceChildren(
      ...games.map((game) => {
        const card = el("button", "card");
        card.type = "button";
        card.style.setProperty("--accent", game.color);
        if (layout === "grid") {
          const shot = previewOf(game);
          shot.className = "card-shot";
          shot.setAttribute("aria-hidden", "true");
          card.append(shot);
        }
        const text = el("span", "card-text");
        text.append(el("span", "card-name", game.name), el("span", "card-tagline", game.tagline));
        const best = getBest(game.id);
        card.append(text, el("span", "card-best", best > 0 ? `Best ${best}` : "New"));
        card.addEventListener("click", () => onPick(game));
        return card;
      }),
    );
  }
  viewToggle.addEventListener("click", () => {
    const settings = getSettings();
    settings.layout = settings.layout === "grid" ? "list" : "grid";
    saveSettings(settings);
    showGames();
  });
  showGames();
  screen.append(gamesBox);

  const settings = el("button", "toggle", "Settings");
  settings.type = "button";
  settings.addEventListener("click", onSettings);
  const footer = el("footer", "menu-footer");
  footer.append(settings, el("span", "menu-version", `v${currentVersion}`));
  screen.append(footer);

  root.replaceChildren(screen);
  return stop;
}
