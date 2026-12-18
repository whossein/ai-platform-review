// Verify the packaged server and web assets match the build exercised by Playwright.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { extractFile, listPackage } from "@electron/asar";

const archives = readdirSync("release", { recursive: true })
  .filter(name => /(^|[\\/])resources[\\/]app\.asar$/i.test(name));
assert.ok(archives.length, "No packaged Electron archive found");
const web = join("apps", "web", "dist");
const files = [
  "main.cjs", "preload.cjs", join("dist", "server.cjs"),
  ...readdirSync(web, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name)),
];
for (const name of archives) {
  const archive = join("release", name);
  for (const entry of listPackage(archive)) {
    assert.doesNotMatch(entry, /[\\/]node_modules[\\/](tar|glob|minimatch|npm|playwright(?:-core)?|electron-builder)[\\/]/);
  }
  for (const file of files) {
    assert.ok(extractFile(archive, file).equals(readFileSync(file)), `Packaged file differs: ${file}`);
  }
  console.log(`PASS ${name}: ${files.length} files match and build dependencies are absent`);
}
