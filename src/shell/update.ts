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
}

export interface Progress {
  received: number;
  /** Total bytes, or 0 when the server did not say. */
  total: number;
}

interface Release {
  tag_name: string;
  html_url: string;
  body: string | null;
  assets: { name: string; browser_download_url: string }[];
}

interface UpdaterPlugin {
  download(options: { url: string }): Promise<void>;
  install(): Promise<void>;
  addListener(event: "progress", listener: (progress: Progress) => void): Promise<PluginListenerHandle>;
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

let pending: Promise<Update | null> | null = null;

async function fetchUpdate(): Promise<Update | null> {
  const response = await fetch(LATEST, { headers: { Accept: "application/vnd.github+json" } });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const release = (await response.json()) as Release;
  const version = release.tag_name.replace(/^v/, "");
  const apk = release.assets.find((asset) => asset.name.endsWith(".apk"));
  if (!apk || !isNewer(version, currentVersion)) return null;
  return {
    version,
    url: apk.browser_download_url,
    page: release.html_url,
    notes: release.body ?? "",
  };
}

/**
 * Asks GitHub whether a newer release exists. The answer is cached for the
 * app launch unless `force` is set. Rejects when GitHub cannot be reached.
 */
export function checkForUpdate(force = false): Promise<Update | null> {
  if (!updatesEnabled) return Promise.resolve(null);
  if (force || !pending) {
    const attempt = fetchUpdate();
    pending = attempt;
    // A failed check should not be remembered as the answer.
    attempt.catch(() => {
      if (pending === attempt) pending = null;
    });
  }
  return pending;
}

/** Downloads the APK inside the app, reporting progress as it goes. */
export async function downloadUpdate(
  update: Update,
  onProgress: (progress: Progress) => void,
): Promise<void> {
  const handle = await Updater.addListener("progress", onProgress);
  try {
    await Updater.download({ url: update.url });
  } finally {
    void handle.remove();
  }
}

/**
 * Hands the downloaded APK to Android's installer. Returns "needs-permission"
 * when Android first has to be told this app may install apps; the settings
 * page for that has been opened and the player should try again afterwards.
 */
export async function installUpdate(): Promise<"started" | "needs-permission"> {
  try {
    await Updater.install();
    return "started";
  } catch (error) {
    if ((error as { code?: string }).code === "NEEDS_PERMISSION") return "needs-permission";
    throw error;
  }
}

/** Release notes for a version from the changelog bundled with the app. */
export function bundledNotes(version: string): string {
  const sections = changelog.split(/^## /m).slice(1);
  const section = sections.find((text) => text.split("\n", 1)[0]!.trim() === version);
  return section ? section.slice(section.indexOf("\n") + 1).trim() : "";
}
