import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { runGame, type Host } from "./shell/host";
import { showMenu } from "./shell/menu";
import { showSettings } from "./shell/settings";
import { resumeUpdate, startUpdates } from "./shell/update";
import "./style.css";

const root = document.getElementById("app")!;
let host: Host | null = null;
let inSettings = false;
/** Cleans up the screen currently shown, if it needs it. */
let leave: (() => void) | null = null;

function openMenu(): void {
  host?.destroy();
  host = null;
  leave?.();
  inSettings = false;
  leave = showMenu(
    root,
    (game) => {
      leave?.();
      leave = null;
      host = runGame(root, game, openMenu);
    },
    () => {
      leave?.();
      inSettings = true;
      leave = showSettings(root, openMenu);
    },
  );
}

if (Capacitor.isNativePlatform()) {
  void App.addListener("backButton", () => {
    if (host) host.back();
    else if (inSettings) openMenu();
    else void App.exitApp();
  });
  void App.addListener("pause", () => host?.pause());
  void App.addListener("resume", resumeUpdate);
}

openMenu();
void startUpdates();
