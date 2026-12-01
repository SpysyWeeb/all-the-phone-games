import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import changelog from "../../CHANGELOG.md?raw";

const LATEST = "https://api.github.com/repos/SpysyWeeb/all-the-phone-games/releases/latest";

export interface Update {
  version: string;
  /** Direct link to the new APK. */
  url: string;
  /** The release page, as a fallback if the in-app download fails. */
  page: string;
  /** Release notes in Markdown; may be empty. */
  notes: string;
  /** SHA-256 of the APK as published by GitHub, when it reports one. */
  sha256?: string;
}

/** Where the updater is. Screens render from this and subscribe to changes. */
export type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "current" }
  | { phase: "check-failed" }
  | { phase: "available"; update: Update; message?: string }
  | { phase: "downloading"; update: Update; received: number; total: number }
  | { phase: "ready"; update: Update; message?: string }
  | { phase: "installing"; update: Update; message?: string };

interface Release {
  tag_name: string;
  html_url: string;
  body: string | null;
  assets: { name: string; browser_download_url: string; digest?: string | null }[];
}

interface UpdaterPlugin {
  isUnmetered(): Promise<{ unmetered: boolean }>;
  download(options: { url: string; sha256?: string }): Promise<void>;
  install(): Promise<void>;
  addListener(
    event: "progress",
    listener: (progress: { received: number; total: number }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    event: "installResult",
    listener: (result: { status: "confirm" | "failed"; message: string }) => void,
  ): Promise<PluginListenerHandle>;
}

const Updater = registerPlugin<UpdaterPlugin>("Updater");

export const currentVersion = __APP_VERSION__;

/** Only the Android app can download and install an APK itself. */
export const canInstallInApp = Capacitor.isNativePlatform();

// Only builds installed from GitHub check for updates. A Play Store build must
// be built with VITE_UPDATE_CHECK=off, because Play requires apps to update
// through Play alone.
export const updatesEnabled =
  import.meta.env.VITE_UPDATE_CHECK !== "off" && (canInstallInApp || import.meta.env.DEV);

function isNewer(candidate: string, current: string): boolean {
  const a = candidate.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

let state: UpdateState = { phase: "idle" };
const listeners = new Set<(state: UpdateState) => void>();
let waitingForPermission = false;

function set(next: UpdateState): void {
  state = next;
  for (const listener of listeners) listener(state);
}

export function getUpdateState(): UpdateState {
  return state;
}

/** Calls `listener` now and on every change. Returns a function that stops it. */
export function watchUpdates(listener: (state: UpdateState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

async function fetchUpdate(): Promise<Update | null> {
  const response = await fetch(LATEST, { headers: { Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const release = (await response.json()) as Release;
  const version = release.tag_name.replace(/^v/, "");
  const apk = release.assets.find((asset) => asset.name.endsWith(".apk"));
  if (!apk || !isNewer(version, currentVersion)) return null;
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(apk.digest ?? "");
  return {
    version,
    url: apk.browser_download_url,
    page: release.html_url,
    notes: release.body ?? "",
    sha256: digest?.[1],
  };
}

/** Asks GitHub whether a newer release exists. Does nothing mid-download or mid-install. */
export async function checkForUpdate(): Promise<void> {
  if (!updatesEnabled) return;
  if (["checking", "downloading", "ready", "installing"].includes(state.phase)) return;
  set({ phase: "checking" });
  try {
    const update = await fetchUpdate();
    set(update ? { phase: "available", update } : { phase: "current" });
  } catch {
    set({ phase: "check-failed" });
  }
}

/** Downloads the available update inside the app. */
export async function downloadUpdate(): Promise<void> {
  if (state.phase !== "available" || !canInstallInApp) return;
  const { update } = state;
  set({ phase: "downloading", update, received: 0, total: 0 });
  const handle = await Updater.addListener("progress", ({ received, total }) => {
    if (state.phase === "downloading") set({ phase: "downloading", update, received, total });
  });
  try {
    await Updater.download({ url: update.url, sha256: update.sha256 });
    set({ phase: "ready", update });
  } catch (error) {
    const damaged = (error as { code?: string }).code === "DAMAGED";
    set({
      phase: "available",
      update,
      message: damaged
        ? "The download was damaged. Try again."
        : "The download failed. Check your connection and try again.",
    });
  } finally {
    void handle.remove();
  }
}

/** Hands the downloaded update to Android's installer. */
export async function installUpdate(): Promise<void> {
  if (state.phase !== "ready") return;
  const { update } = state;
  set({ phase: "installing", update });
  try {
    await Updater.install();
    // From here Android either replaces the app (this process ends) or
    // answers through the installResult listener below.
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "NEEDS_PERMISSION") {
      waitingForPermission = true;
      set({
        phase: "ready",
        update,
        message: "Allow this app to install apps on the screen that opened, then come back.",
      });
    } else if (code === "UNUSABLE") {
      set({ phase: "available", update, message: "The downloaded update could not be used." });
    } else {
      set({ phase: "ready", update, message: "The install could not be started. Tap Install to try again." });
    }
  }
}

/** Call when the app returns to the front: an install waiting on permission goes on. */
export function resumeUpdate(): void {
  if (waitingForPermission && state.phase === "ready") {
    waitingForPermission = false;
    void installUpdate();
  }
}

/**
 * Runs once at launch: checks for an update and, on an unmetered network,
 * downloads it so it is ready to install with one tap.
 */
export async function startUpdates(): Promise<void> {
  if (!updatesEnabled) return;
  if (canInstallInApp) {
    void Updater.addListener("installResult", ({ status, message }) => {
      if (state.phase !== "installing") return;
      const { update } = state;
      if (status === "confirm") set({ phase: "installing", update, message });
      else set({ phase: "ready", update, message });
    });
  }
  await checkForUpdate();
  if (state.phase !== "available" || !canInstallInApp) return;
  try {
    const { unmetered } = await Updater.isUnmetered();
    if (unmetered) await downloadUpdate();
  } catch {
    // Unknown network: leave the download to a tap.
  }
}

/** Release notes for a version from the changelog bundled with the app. */
export function bundledNotes(version: string): string {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((text) => text.split("\n", 1)[0]!.trim() === version);
  return section ? section.slice(section.indexOf("\n") + 1).trim() : "";
}

/**
 * The first time the app starts as a newer version than it last ran as,
 * returns true once so the menu can point at the release notes.
 */
export function justUpdated(): boolean {
  const KEY = "atpg:last-version";
  try {
    const last = localStorage.getItem(KEY);
    if (last === currentVersion) return false;
    localStorage.setItem(KEY, currentVersion);
    return last !== null && isNewer(currentVersion, last);
  } catch {
    return false;
  }
}
