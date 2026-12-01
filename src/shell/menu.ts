import { games } from "../games";
import { getBest, getSettings, saveSettings } from "./storage";
import { checkForUpdate } from "./update";
import type { GameDef } from "./types";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function showMenu(root: HTMLElement, onPick: (game: GameDef) => void): void {
  const screen = el("main", "menu");

  const header = el("header", "menu-header");
  header.append(el("h1", "menu-title", "All The Phone Games"));
  header.append(el("p", "menu-sub", "Pick one. Play a bit. Put it down."));
  screen.append(header);

  void checkForUpdate().then((update) => {
    if (!update) return;
    const banner = el("a", "update", `Version ${update.version} is out. Tap to download.`);
    banner.href = update.url;
    banner.target = "_blank";
    banner.rel = "noopener";
    header.after(banner);
  });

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

  const settings = getSettings();
  const toggle = el("button", "toggle");
  toggle.type = "button";
  const paint = () => {
    toggle.textContent = `Vibration: ${settings.vibration ? "on" : "off"}`;
    toggle.setAttribute("aria-pressed", String(settings.vibration));
  };
  toggle.addEventListener("click", () => {
    settings.vibration = !settings.vibration;
    saveSettings(settings);
    paint();
  });
  paint();
  const footer = el("footer", "menu-footer");
  footer.append(toggle, el("span", "menu-version", `v${__APP_VERSION__}`));
  screen.append(footer);

  root.replaceChildren(screen);
}
