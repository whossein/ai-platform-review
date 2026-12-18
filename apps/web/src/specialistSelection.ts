import type { EstimateResponse, SpecialistSelection } from "./api.js";

export function estimateSpecialists(estimate: EstimateResponse): SpecialistSelection[] {
  return estimate.specialists ? [...estimate.specialists] : [
    ...estimate.agents.map((name) => ({ id: name, name, selected: true, disabled: false, required: false })),
    ...estimate.skipped.filter((name) => !estimate.agents.includes(name))
      .map((name) => ({ id: name, name, selected: false, disabled: false, required: false })),
  ];
}

export function reconcileSelection(
  estimate: EstimateResponse, previous: ReadonlySet<string> | undefined,
  previousEstimate: EstimateResponse | null,
): Set<string> {
  const old = previousEstimate ? estimateSpecialists(previousEstimate) : [];
  const current = estimateSpecialists(estimate);
  return new Set(current.filter((s) => {
    const prior = old.find((item) => item.id === s.id ||
      (!previousEstimate?.specialists && item.name === s.name));
    if (s.disabled) return false;
    if (s.required) return true;
    if (!previous || !prior) return s.selected;
    if (previous.has(s.id)) return true;
    // A name from legacy storage must never silently select multiple IDs.
    return previous.has(s.name) && current.filter(item => item.name === s.name).length === 1;
  }).map((s) => s.id));
}

/** Mixed-model estimates must follow the actual selected tiers. */
export function selectionCost(estimate: EstimateResponse, selected: ReadonlySet<string>): number {
  const fallback = estimate.totalAgents ? estimate.estimatedCostUsd / estimate.totalAgents : 0;
  return estimateSpecialists(estimate).reduce((total, agent) =>
    !agent.disabled && (agent.required || selected.has(agent.id))
      ? total + (agent.estimatedCostUsd ?? fallback) : total, 0);
}
