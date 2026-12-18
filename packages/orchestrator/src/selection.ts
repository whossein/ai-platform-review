import type { AgentDefinition, AgentId, SpecialistSelectionMode } from "@ai-review/core";
import { plan } from "./planner.js";

export interface SelectionOptions {
  readonly selectionMode?: SpecialistSelectionMode | undefined;
  /** IDs, or unique display names for older clients. */
  readonly selectedSpecialists?: readonly string[] | undefined;
  readonly disabledAgents?: readonly string[] | undefined;
  /** Trusted deployment policy, never taken from a request's env overrides. */
  readonly requiredAgents?: readonly string[] | undefined;
}

interface SelectionInput extends SelectionOptions {
  readonly diff: string;
  readonly agents: readonly AgentDefinition[];
  readonly hasProjectInstructions?: boolean | undefined;
}

export const PROJECT_LOCKED_AGENTS: ReadonlySet<string> = new Set(["agent.security-reviewer"]);

function invalid(reason: string): never {
  throw new Error(`invalid specialist selection: ${reason}`);
}

/** Both estimation and execution resolve policy against the same registry. */
export function selectSpecialists(input: SelectionInput) {
  const { agents, selectedSpecialists: requested } = input;
  if (requested !== undefined && !Array.isArray(requested)) {
    invalid("selectedSpecialists must be an array of agent IDs");
  }
  const mode = input.selectionMode === undefined
    ? requested === undefined ? "auto" : requested.length ? "manual" : "rules-only"
    : input.selectionMode;
  if (mode !== "auto" && mode !== "manual" && mode !== "rules-only") {
    invalid("choose auto, manual or rules-only");
  }
  if (mode === "manual" && !requested?.length) {
    invalid("select at least one specialist or choose rules-only");
  }
  if ((mode === "auto" && requested !== undefined) || (mode === "rules-only" && requested?.length)) {
    invalid("send selectedSpecialists only for manual selection");
  }

  const byId = new Map<string, AgentDefinition>(agents.map(agent => [agent.id, agent]));
  const wanted = new Set<AgentId>();
  const omitted = new Map<AgentId, string>();
  if (mode === "auto") {
    const automatic = plan({ diff: input.diff, agents, hasProjectInstructions: input.hasProjectInstructions ?? false });
    for (const agent of automatic.selected) wanted.add(agent.id);
    for (const { agent, reason } of automatic.skipped) omitted.set(agent.id, reason);
  } else if (mode === "manual") {
    for (const value of requested ?? []) {
      if (typeof value !== "string" || !value.trim()) invalid("provide a non-empty agent ID");
      const key = value.trim();
      const exact = byId.get(key);
      if (exact) {
        wanted.add(exact.id);
        continue;
      }
      const matches = agents.filter(agent => agent.name === key);
      if (!matches.length) invalid(`unknown specialist "${key}". Refresh the estimate and use an agent ID`);
      if (matches.length > 1) invalid(`ambiguous name "${key}". Use one of ${matches.map(a => a.id).join(", ")}`);
      wanted.add(matches[0]!.id);
    }
  }

  // Rules-only is always free of model calls. Within AI modes a required
  // specialist overrides both manual omission and older project settings.
  const required = new Set(input.requiredAgents ?? []);
  if (mode !== "rules-only") {
    for (const id of required) {
      if (!byId.has(id)) invalid(`unknown required agent ID "${id}". Check AI_REVIEW_REQUIRED_AGENTS`);
    }
  }
  const off = new Set(input.disabledAgents ?? []);
  const selected: AgentDefinition[] = [];
  const skipped: { agent: AgentDefinition; reason: string }[] = [];
  const specialists = agents.map(agent => {
    const mandatory = required.has(agent.id);
    const disabled = off.has(agent.id) && !mandatory && !PROJECT_LOCKED_AGENTS.has(agent.id);
    const active = mode !== "rules-only" && !disabled && (mandatory || wanted.has(agent.id));
    if (active) selected.push(agent);
    else skipped.push({
      agent,
      reason: mode === "rules-only" ? "rules-only" : disabled ? "project-disabled" :
        omitted.get(agent.id) ?? "not-selected",
    });
    return { id: agent.id, name: agent.name, selected: active, disabled, required: mandatory };
  });
  selected.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
  return { mode, selected, skipped, specialists };
}
