export interface ReviewCapacityMetrics {
  active: number;
  peak: number;
  completed: number;
  partial?: number;
  cancelled?: number;
  denied: number;
  failed: number;
  busy: number;
  totalMs: number;
  maxActive: number;
  uptimeSeconds: number;
}

export function summarizeMetrics(m: ReviewCapacityMetrics) {
  const finished = m.completed + (m.partial ?? 0) + (m.cancelled ?? 0) + m.denied + m.failed;
  return {
    utilization: m.maxActive > 0 ? Math.min(100, Math.round(m.active / m.maxActive * 100)) : 0,
    averageSeconds: finished > 0 ? m.totalMs / finished / 1000 : null,
  };
}
