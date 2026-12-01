import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { runGame, type Host } from "./shell/host";
import { showMenu } from "./shell/menu";
import { showSettings } from "./shell/settings";
import "./style.css";

const root = document.getElementById("app")!;
let host: Host | null = null;
let inSettings = false;

function openMenu(): void {
  host?.destroy();
  host = null;
  inSettings = false;
  showMenu(
    root,
    (game) => {
      host = runGame(root, game, openMenu);
    },
    () => {
      inSettings = true;
      showSettings(root, openMenu);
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
}

openMenu();
