import { getApiEnv } from "@/config/env";

export function jobPlanRuntimeBaseUrl(input?: string) {
  return (input?.trim() || getApiEnv().JOB_PLAN_RUNTIME_BASE_URL || "http://108.136.189.225:8083").replace(/\/$/u, "");
}
