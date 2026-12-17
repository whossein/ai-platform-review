import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCommits } from "@semantic-release/commit-analyzer";
import config from "../release.config.js";

for (const [message, expected] of [
  ["docs: update guide", "patch"],
  ["fix(api): check role", "patch"],
  ["feat: add queue", "minor"],
  ["feat!: replace API", "major"],
  ["fix(api)!: remove route", "major"],
  ["fix: change format\n\nBREAKING CHANGE: new schema", "major"],
]) {
  test(message, async () => {
    const result = await analyzeCommits(config.plugins[0][1], { commits: [{ message }], logger: { log() {} } });
    assert.equal(result, expected);
  });
}
