import { describe, expect, it } from "vitest";
import { summarizeMetrics, type ReviewCapacityMetrics } from "./team-metrics.js";

const metrics: ReviewCapacityMetrics = {
  active: 2, maxActive: 8, peak: 3, completed: 4, denied: 0,
  failed: 0, busy: 0, totalMs: 12000, uptimeSeconds: 60,
};

describe("review capacity summary", () => {
  it("calculates utilization and average duration in seconds", () => {
    expect(summarizeMetrics(metrics)).toEqual({ utilization: 25, averageSeconds: 3 });
  });
  it("handles an empty server and bounds utilization", () => {
    expect(summarizeMetrics({ ...metrics, maxActive: 0, completed: 0 })).toEqual({
      utilization: 0, averageSeconds: null,
    });
    expect(summarizeMetrics({ ...metrics, partial: 1, cancelled: 1 }).averageSeconds).toBe(2);
    expect(summarizeMetrics({ ...metrics, denied: 2, failed: 2 }).averageSeconds).toBe(1.5);
    expect(summarizeMetrics({ ...metrics, active: 10 }).utilization).toBe(100);
  });
});
