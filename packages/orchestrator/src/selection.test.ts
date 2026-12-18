import { describe, expect, it } from "vitest";
import { SPECIALISTS, makeSpecialistDefinition } from "@ai-review/shared";
import { selectSpecialists } from "./selection.js";

const agents = SPECIALISTS.map(s => makeSpecialistDefinition(s));
const input = { diff: "+++ b/change.css\n@@ -0,0 +1 @@\n+a {}", agents };
const code = agents.find(a => a.id === "agent.code-reviewer")!;
const security = agents.find(a => a.id === "agent.security-reviewer")!;
const manual = { ...input, selectionMode: "manual" as const, selectedSpecialists: [code.id] };

describe("specialist selection policy", () => {
  it("uses IDs across display renames, and deduplicates legacy names and IDs", () => {
    const renamed = { ...code, name: "Renamed" };
    expect(selectSpecialists({ ...manual, agents: [renamed] }).selected).toEqual([renamed]);
    expect(selectSpecialists({ ...manual, selectedSpecialists: [code.name, code.id] }).selected).toEqual([code]);
  });
  it("rejects ambiguous legacy names but resolves exact IDs", () => {
    const duplicate = { ...security, name: code.name };
    const options = { ...manual, agents: [code, duplicate] };
    expect(selectSpecialists(options).selected).toEqual([code]);
    expect(() => selectSpecialists({ ...options, selectedSpecialists: [code.name] })).toThrow(/ambiguous.*agent.code-reviewer/);
  });
  it("keeps required reviewers ahead of project exclusions, without forcing security manually", () => {
    expect(selectSpecialists(manual).selected).toEqual([code]);
    expect(selectSpecialists({ ...manual, disabledAgents: [code.id] }).selected).toEqual([]);
    const policy = { disabledAgents: [code.id], requiredAgents: [code.id] };
    expect(selectSpecialists({ ...input, ...policy }).selected).toContain(code);
    expect(selectSpecialists({ ...manual, ...policy }).selected).toEqual([code]);
    expect(selectSpecialists({ ...manual, selectedSpecialists: [security.id], disabledAgents: [security.id] }).selected).toEqual([security]);
  });
  it("honors explicit and legacy rules-only even when policy requires AI reviewers", () => {
    for (const options of [{ selectionMode: "rules-only" as const }, { selectedSpecialists: [] }]) {
      const result = selectSpecialists({ ...input, ...options, requiredAgents: [security.id] });
      expect(result.mode).toBe("rules-only");
      expect(result.selected).toEqual([]);
    }
  });
  it("rejects malformed or contradictory inputs instead of silently choosing a paid mode", () => {
    for (const bad of [{ selectionMode: "manual" }, { selectionMode: "auto", selectedSpecialists: [] },
      { selectionMode: "rules-only", selectedSpecialists: [code.id] }, { selectedSpecialists: [null] },
      { selectedSpecialists: "code" }, { selectedSpecialists: [""] }, { requiredAgents: ["missing"] }]) {
      expect(() => selectSpecialists({ ...input, ...bad } as typeof input)).toThrow(/invalid specialist selection/);
    }
  });
});
