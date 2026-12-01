import { el, renderNotes } from "./dom";
import { getSettings, saveSettings } from "./storage";
import {
  bundledNotes,
  canInstallInApp,
  checkForUpdate,
  currentVersion,
  downloadUpdate,
  installUpdate,
  updatesEnabled,
  watchUpdates,
  type Update,
  type UpdateState,
} from "./update";

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

/** Shows the settings screen. Returns a function to call when leaving it. */
export function showSettings(root: HTMLElement, onBack: () => void): () => void {
  const screen = el("main", "menu");

  const header = el("header", "settings-header");
  const back = el("button", "back", "‹ Back");
  back.type = "button";
  back.addEventListener("click", onBack);
  header.append(back, el("h1", "menu-title", "Settings"));
  screen.append(header);

  // Vibration
  const settings = getSettings();
  const toggle = el("button", "row");
  toggle.type = "button";
  const toggleValue = el("span", "row-value");
  toggle.append(el("span", "", "Vibration"), toggleValue);
  const paintToggle = () => {
    toggleValue.textContent = settings.vibration ? "On" : "Off";
    toggle.setAttribute("aria-pressed", String(settings.vibration));
  };
  toggle.addEventListener("click", () => {
    settings.vibration = !settings.vibration;
    saveSettings(settings);
    paintToggle();
  });
  paintToggle();
  screen.append(toggle);

  // Updates
  const panel = el("section", "panel");
  const status = el("p", "panel-status");
  const actions = el("div", "panel-actions");
  const bar = el("div", "progress");
  const fill = el("div", "progress-fill");
  bar.append(fill);
  panel.append(el("h2", "panel-title", `Version ${currentVersion}`), status, bar, actions);

  const notesTitle = el("h2", "panel-title");
  const notesBody = el("div", "");
  const notesPanel = el("section", "panel");
  notesPanel.append(notesTitle, notesBody);
  let notesShown = "";

  function showNotes(version: string, markdown: string): void {
    if (notesShown === version) return;
    notesShown = version;
    notesTitle.textContent = `What's new in ${version}`;
    notesBody.replaceChildren(
      markdown.trim() ? renderNotes(markdown) : el("p", "panel-status", "No notes for this version."),
    );
  }

  function button(label: string, primary: boolean, action: () => void): HTMLButtonElement {
    const node = el("button", primary ? "btn btn-primary" : "btn btn-quiet", label);
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }

  function pageLink(update: Update): HTMLAnchorElement {
    const link = el("a", "panel-link", "Open the download page instead");
    link.href = update.page;
    link.target = "_blank";
    link.rel = "noopener";
    return link;
  }

  function render(state: UpdateState): void {
    bar.hidden = state.phase !== "downloading";
    if ("update" in state) {
      showNotes(state.update.version, state.update.notes || bundledNotes(state.update.version));
    } else {
      showNotes(currentVersion, bundledNotes(currentVersion));
    }

    switch (state.phase) {
      case "idle":
        status.textContent = "";
        actions.replaceChildren();
        if (updatesEnabled) actions.append(button("Check for updates", false, () => void checkForUpdate()));
        break;
      case "checking":
        status.textContent = "Checking for updates…";
        actions.replaceChildren();
        break;
      case "current":
        status.textContent = "You're up to date.";
        actions.replaceChildren(button("Check for updates", false, () => void checkForUpdate()));
        break;
      case "check-failed":
        status.textContent = "Couldn't reach GitHub to check for updates.";
        actions.replaceChildren(button("Check for updates", false, () => void checkForUpdate()));
        break;
      case "available":
        status.textContent = state.message ?? `Version ${state.update.version} is available.`;
        if (canInstallInApp) {
          actions.replaceChildren(
            button(state.message ? "Try again" : "Download and install", true, () => {
              void downloadUpdate().then(installUpdate);
            }),
          );
          if (state.message) actions.append(pageLink(state.update));
        } else {
          const link = el("a", "btn btn-primary btn-link", "Download");
          link.href = state.update.url;
          actions.replaceChildren(link);
        }
        break;
      case "downloading": {
        const { received, total } = state;
        if (total > 0) {
          const percent = Math.min(100, Math.round((received / total) * 100));
          fill.style.width = `${percent}%`;
          status.textContent = `Downloading version ${state.update.version}… ${percent}% (${megabytes(received)} of ${megabytes(total)})`;
        } else {
          fill.style.width = "0%";
          status.textContent = `Downloading version ${state.update.version}… ${megabytes(received)}`;
        }
        actions.replaceChildren();
        break;
      }
      case "ready":
        status.textContent = state.message ?? `Version ${state.update.version} is ready to install.`;
        actions.replaceChildren(button("Install", true, () => void installUpdate()));
        if (state.message) actions.append(pageLink(state.update));
        break;
      case "installing":
        status.textContent =
          state.message ?? `Installing version ${state.update.version}… The app will close when it's done.`;
        actions.replaceChildren();
        break;
    }
  }

  const stop = watchUpdates(render);
  screen.append(panel, notesPanel);
  root.replaceChildren(screen);
  return stop;
}
