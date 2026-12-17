/**
 * Minimal hash router: `#/<tab>[/<projectId>[/<projectSubTab>]]`.
 * Hash routing keeps deep links working without server-side fallbacks.
 */

export type ProjectSubTab =
  | "mrs"
  | "reviews"
  | "instructions"
  | "members"
  | "index"
  | "scan"
  | "developers";

const SUB_TABS: readonly ProjectSubTab[] = [
  "mrs",
  "reviews",
  "instructions",
  "members",
  "index",
  "scan",
  "developers",
];

const TABS = [
  "howitworks",
  "review",
  "review-queue",
  "projects",
  "team-metrics",
  "users",
  "audit",
  "profile",
  "skills",
  "history",
  "settings",
];

export interface RouteState {
  tab: string;
  projectId: string | null;
  subTab: ProjectSubTab;
}

export function parseRoute(hash: string): RouteState {
  const [tab = "", projectId = "", sub = ""] = hash
    .replace(/^#\/?/, "")
    .split("/")
    .map(decodeURIComponent);
  return {
    tab: TABS.includes(tab) ? tab : "review",
    projectId: tab === "projects" && projectId ? projectId : null,
    subTab: (SUB_TABS as readonly string[]).includes(sub)
      ? (sub as ProjectSubTab)
      : "mrs",
  };
}

export function buildRoute(r: RouteState): string {
  let h = `#/${r.tab}`;
  if (r.tab === "projects" && r.projectId) {
    h += `/${encodeURIComponent(r.projectId)}`;
    if (r.subTab !== "mrs") h += `/${r.subTab}`;
  }
  return h;
}
