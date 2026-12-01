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
  type Update,
} from "./update";

function megabytes(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function showSettings(root: HTMLElement, onBack: () => void): void {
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
  bar.hidden = true;
  panel.append(el("h2", "panel-title", `Version ${currentVersion}`), status, bar, actions);

  const notesTitle = el("h2", "panel-title");
  const notesBody = el("div", "");
  const notesPanel = el("section", "panel");
  notesPanel.append(notesTitle, notesBody);

  function showNotes(version: string, markdown: string): void {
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

  async function install(update: Update): Promise<void> {
    try {
      const result = await installUpdate();
      status.textContent =
        result === "needs-permission"
          ? "Allow this app to install apps in the screen that opened, then come back and tap Install."
          : "Follow Android's prompt to finish installing.";
    } catch {
      status.textContent = "The installer could not be opened.";
    }
    actions.replaceChildren(button("Install", true, () => void install(update)), pageLink(update));
  }

  async function download(update: Update): Promise<void> {
    actions.replaceChildren();
    bar.hidden = false;
    fill.style.width = "0%";
    status.textContent = "Starting download…";
    try {
      await downloadUpdate(update, ({ received, total }) => {
        if (total > 0) {
          const percent = Math.min(100, Math.round((received / total) * 100));
          fill.style.width = `${percent}%`;
          status.textContent = `Downloading… ${percent}% (${megabytes(received)} of ${megabytes(total)})`;
        } else {
          status.textContent = `Downloading… ${megabytes(received)}`;
        }
      });
    } catch {
      bar.hidden = true;
      status.textContent = "The download failed. Check your connection and try again.";
      actions.replaceChildren(button("Try again", true, () => void download(update)), pageLink(update));
      return;
    }
    fill.style.width = "100%";
    await install(update);
  }

  function offer(update: Update): void {
    status.textContent = `Version ${update.version} is available.`;
    showNotes(update.version, update.notes || bundledNotes(update.version));
    if (canInstallInApp) {
      actions.replaceChildren(button("Download and install", true, () => void download(update)));
    } else {
      const link = el("a", "btn btn-primary btn-link", "Download");
      link.href = update.url;
      actions.replaceChildren(link);
    }
  }

  async function check(force: boolean): Promise<void> {
    status.textContent = "Checking for updates…";
    actions.replaceChildren();
    bar.hidden = true;
    try {
      const update = await checkForUpdate(force);
      if (update) {
        offer(update);
        return;
      }
      status.textContent = "You're up to date.";
    } catch {
      status.textContent = "Couldn't reach GitHub to check for updates.";
    }
    actions.replaceChildren(button("Check for updates", false, () => void check(true)));
  }

  showNotes(currentVersion, bundledNotes(currentVersion));
  if (updatesEnabled) {
    void check(false);
  } else {
    status.textContent = "";
  }

  screen.append(panel, notesPanel);
  root.replaceChildren(screen);
}
