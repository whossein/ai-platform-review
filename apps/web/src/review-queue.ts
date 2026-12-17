export interface ReviewJob {
  id: string;
  status: string;
  mrUrl: string;
  projectId: string;
  createdAt: string;
}

export function canCancelJob(job: Pick<ReviewJob, "status">): boolean {
  return job.status === "pending" || job.status === "queued";
}
