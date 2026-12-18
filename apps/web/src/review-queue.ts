import type { ReviewExecution } from "@ai-review/core";
export interface ReviewJob {
  execution?: ReviewExecution;
  id: string;
  status: string;
  mrUrl: string;
  projectId: string;
  createdAt: string;
}

export function canCancelJob(job: Pick<ReviewJob, "status">): boolean {
  return job.status === "pending" || job.status === "queued";
}
