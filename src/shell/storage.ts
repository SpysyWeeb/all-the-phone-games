// Everything is kept on the device in localStorage. Reads and writes are
// guarded so the app still runs if storage is unavailable.

const PREFIX = "atpg:";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the value just isn't remembered.
  }
}

export function getBest(gameId: string): number {
  return read(`best:${gameId}`, 0);
}

/** Saves the score if it beats the stored best. Returns true on a new best. */
export function submitScore(gameId: string, score: number): boolean {
  if (score <= getBest(gameId)) return false;
  write(`best:${gameId}`, score);
  return true;
}

/** What a game last kept with `putSave`, or null. */
export function getSave(gameId: string): unknown {
  return read<unknown>(`save:${gameId}`, null);
}

/** Replaces what is kept for a game. `undefined` is kept as null. */
export function putSave(gameId: string, value: unknown): void {
  write(`save:${gameId}`, value === undefined ? null : value);
}

export interface Settings {
  vibration: boolean;
  /** How the menu shows the games. */
  layout: "grid" | "list";
}

export function getSettings(): Settings {
  return { vibration: true, layout: "grid", ...read<Partial<Settings>>("settings", {}) };
}

export function saveSettings(settings: Settings): void {
  write("settings", settings);
}
