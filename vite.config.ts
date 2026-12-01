import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };

export default defineConfig({
  // Relative base so the bundle loads from the APK's local asset server.
  base: "./",
  define: { __APP_VERSION__: JSON.stringify(version) },
});
