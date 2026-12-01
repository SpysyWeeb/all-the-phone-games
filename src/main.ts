import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { runGame, type Host } from "./shell/host";
import { showMenu } from "./shell/menu";
import "./style.css";

const root = document.getElementById("app")!;
let host: Host | null = null;

function openMenu(): void {
  host?.destroy();
  host = null;
  showMenu(root, (game) => {
    host = runGame(root, game, openMenu);
  });
}

if (Capacitor.isNativePlatform()) {
  void App.addListener("backButton", () => {
    if (host) host.back();
    else void App.exitApp();
  });
  void App.addListener("pause", () => host?.pause());
}

openMenu();
