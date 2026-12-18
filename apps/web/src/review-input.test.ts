import { describe, expect, it } from "vitest";
import { directoryDiff, eligiblePath, filesToDiff, zipDiff } from "./review-input.js";

describe("review input", () => {
  it("excludes traversal, secrets and generated files", () => {
    for (const path of ["../secret.ts", ".env.json", "node_modules/a.js", "/a.ts", "a\\b.ts"])
      expect(eligiblePath(path)).toBe(false);
    expect(eligiblePath("src/a.ts")).toBe(true);
  });
  it("creates a new-file diff with correct line counts", () => {
    expect(filesToDiff([{path: "src/a.ts", text: "one\ntwo\n"}])).toContain("@@ -0,0 +1,2 @@\n+one\n+two");
    expect(() => filesToDiff([{path: "../a.ts", text: "x"}])).toThrow();
    expect(() => filesToDiff([{path: "a.ts", text: "x".repeat(2 * 1024 * 1024 + 1)}])).toThrow();
  });
  it("rejects malformed ZIP files", async () => {
    await expect(zipDiff(new File(["not a zip"], "bad.zip"))).rejects.toThrow("Invalid ZIP");
  });
});

it("reads the same source from a deflated ZIP and a directory", async () => {
  const bytes = Uint8Array.from(atob("UEsDBBQAAAAIAFMTkl2uaE6HDwAAAA0AAAAKAAAAc3JjL2FwcC50c0vOzysuUUhUsFUwtOYCAFBLAQIUAxQAAAAIAFMTkl2uaE6HDwAAAA0AAAAKAAAAAAAAAAAAAACAAQAAAABzcmMvYXBwLnRzUEsFBgAAAAABAAEAOAAAADcAAAAAAA=="), c => c.charCodeAt(0));
  const archive = new File([bytes], "source.zip");
  const file = new File(["const a = 1;\n"], "app.ts");
  Object.defineProperty(file, "webkitRelativePath", { value: "repo/src/app.ts" });
  const expected = await directoryDiff([file]);
  expect(expected).toContain("+++ b/src/app.ts");
  expect(await zipDiff(archive)).toBe(expected);
});
