import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

import { execFileSync } from "node:child_process";

function releaseVersion() {
  if (process.env.AI_REVIEW_BUILD_VERSION) return process.env.AI_REVIEW_BUILD_VERSION.replace(/^v/, "");
  try {
    return execFileSync("git", ["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*"], {
      cwd: new URL(".", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    }).trim().slice(1);
  } catch {
    return rootPackage.version;
  }
}
const rootPackage = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ["react", "react-dom"] },
  define: {
    __APP_VERSION__: JSON.stringify(releaseVersion()),
  },
  server: {
    port: 5173,
    // proxy removed since AI Studio serves both frontend and API from same Express server
  },
});
