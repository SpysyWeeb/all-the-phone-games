import { Capacitor } from "@capacitor/core";
import { Haptics, ImpactStyle } from "@capacitor/haptics";
import { getSettings } from "./storage";

export function buzz(kind: "light" | "heavy"): void {
  if (!getSettings().vibration) return;
  if (Capacitor.isNativePlatform()) {
    const style = kind === "heavy" ? ImpactStyle.Heavy : ImpactStyle.Light;
    void Haptics.impact({ style }).catch(() => {});
  } else {
    navigator.vibrate?.(kind === "heavy" ? 40 : 10);
  }
}
