import { Capacitor } from "@capacitor/core";

const LATEST = "https://api.github.com/repos/SpysyWeeb/all-the-phone-games/releases/latest";

export interface Update {
  version: string;
  /** Direct link to the new APK. */
  url: string;
}

interface Release {
  tag_name: string;
  assets: { name: string; browser_download_url: string }[];
}

function isNewer(candidate: string, current: string): boolean {
  const a = candidate.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

// Only builds installed from GitHub check for updates. A Play Store build must
// be built with VITE_UPDATE_CHECK=off, because Play requires apps to update
// through Play alone.
const enabled =
  import.meta.env.VITE_UPDATE_CHECK !== "off" &&
  (Capacitor.isNativePlatform() || import.meta.env.DEV);

let pending: Promise<Update | null> | null = null;

async function fetchUpdate(): Promise<Update | null> {
  try {
    const response = await fetch(LATEST, { headers: { Accept: "application/vnd.github+json" } });
    if (!response.ok) return null;
    const release = (await response.json()) as Release;
    const version = release.tag_name.replace(/^v/, "");
    const apk = release.assets.find((asset) => asset.name.endsWith(".apk"));
    if (!apk || !isNewer(version, __APP_VERSION__)) return null;
    return { version, url: apk.browser_download_url };
  } catch {
    // Offline or GitHub unreachable: carry on without an update notice.
    return null;
  }
}

/** Asks GitHub once per app launch whether a newer release exists. */
export function checkForUpdate(): Promise<Update | null> {
  if (!enabled) return Promise.resolve(null);
  pending ??= fetchUpdate();
  return pending;
}
