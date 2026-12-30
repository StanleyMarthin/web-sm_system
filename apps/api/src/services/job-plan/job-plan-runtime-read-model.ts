import type {
  JobPlanRuntimeReadItem,
  JobPlanRuntimeView,
} from "@smsystem/contracts/job-plan-runtime";
import {
  jobPlanRuntimeDetailEnvelopeSchema,
  jobPlanRuntimeListEnvelopeSchema,
} from "@smsystem/contracts/job-plan-runtime";
import { getApiEnv } from "@/config/env";

type Fetcher = typeof fetch;

const RUNTIME_PAGE_LIMIT = 200;
const MAX_RUNTIME_PAGES = 25;
const RUNTIME_TIMEOUT_MS = 2_500;

export interface JobPlanRuntimeReadModel {
  listByCoreIds(userId: string, coreIds: string[]): Promise<JobPlanRuntimeReadItem[]>;
  listByDate?(
    userId: string,
    date: string,
    options?: { view?: JobPlanRuntimeView },
  ): Promise<JobPlanRuntimeReadItem[]>;
  getByPlanId?(userId: string, planId: string): Promise<JobPlanRuntimeReadItem | null>;
}

function baseUrl(input?: string) {
  const value = input?.trim() || getApiEnv().JOB_PLAN_RUNTIME_BASE_URL;
  if (!value) {
    throw new Error("JOB_PLAN_RUNTIME_READ_MODEL_UNAVAILABLE");
  }

  return value.replace(/\/$/u, "");
}

export class HttpJobPlanRuntimeReadModel implements JobPlanRuntimeReadModel {
  constructor(
    private readonly fetcher: Fetcher = fetch,
    private readonly upstreamBaseUrl?: string,
  ) {}

  async listByCoreIds(userId: string, coreIds: string[]): Promise<JobPlanRuntimeReadItem[]> {
    const uniqueCoreIds = [...new Set(coreIds.map((coreId) => coreId.trim()).filter(Boolean))];
    if (uniqueCoreIds.length === 0) return [];

    const itemGroups = await Promise.all(uniqueCoreIds.map((coreId) => this.fetchCore(userId, coreId)));
    return itemGroups.flat();
  }

  async listByDate(
    userId: string,
    date: string,
    options: { view?: JobPlanRuntimeView } = {},
  ): Promise<JobPlanRuntimeReadItem[]> {
    const trimmedUserId = userId.trim();
    const trimmedDate = date.trim();
    if (!trimmedUserId || !/^\d{4}-\d{2}-\d{2}$/u.test(trimmedDate)) return [];

    const params = new URLSearchParams({
      userId: trimmedUserId,
      view: options.view ?? "execution",
      date: trimmedDate,
      limit: String(RUNTIME_PAGE_LIMIT),
    });

    return this.fetchPaginated(params, { emptyOnAuthFailure: true });
  }

  async getByPlanId(userId: string, planId: string): Promise<JobPlanRuntimeReadItem | null> {
    const trimmedUserId = userId.trim();
    const trimmedPlanId = planId.trim();
    if (!trimmedUserId || !trimmedPlanId) return null;

    const params = new URLSearchParams({ userId: trimmedUserId });
    const response = await this.fetcher(
      `${baseUrl(this.upstreamBaseUrl)}/sm/job-plans/v2/${encodeURIComponent(trimmedPlanId)}?${params.toString()}`,
      { signal: AbortSignal.timeout(RUNTIME_TIMEOUT_MS) },
    );

    if (response.status === 401 || response.status === 403 || response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error("JOB_PLAN_RUNTIME_READ_MODEL_UNAVAILABLE");
    }

    const payload = jobPlanRuntimeDetailEnvelopeSchema.parse(await response.json());
    return payload.data;
  }

  private async fetchCore(userId: string, coreId: string): Promise<JobPlanRuntimeReadItem[]> {
    const params = new URLSearchParams({
      userId,
      view: "browse",
      coreId,
      limit: String(RUNTIME_PAGE_LIMIT),
    });
    return this.fetchPaginated(params, { emptyOnAuthFailure: false });
  }

  private async fetchPaginated(
    params: URLSearchParams,
    options: { emptyOnAuthFailure: boolean },
  ): Promise<JobPlanRuntimeReadItem[]> {
    const items: JobPlanRuntimeReadItem[] = [];
    const seen = new Set<string>();
    for (let page = 1; page <= MAX_RUNTIME_PAGES; page++) {
      params.set("page", String(page));
      const response = await this.fetcher(
        `${baseUrl(this.upstreamBaseUrl)}/sm/job-plans/v2?${params.toString()}`,
        { signal: AbortSignal.timeout(RUNTIME_TIMEOUT_MS) },
      );
      if (options.emptyOnAuthFailure && (response.status === 401 || response.status === 403)) {
        return [];
      }
      if (!response.ok) throw new Error("JOB_PLAN_RUNTIME_READ_MODEL_UNAVAILABLE");
      const payload = jobPlanRuntimeListEnvelopeSchema.parse(await response.json());
      for (const item of payload.data.items) {
        if (seen.has(item.plan_id)) throw new Error("JOB_PLAN_RUNTIME_PAGE_REPEATED");
        seen.add(item.plan_id);
        items.push(item);
      }
      if (payload.data.items.length < RUNTIME_PAGE_LIMIT) return items;
    }
    throw new Error("JOB_PLAN_RUNTIME_PAGE_LIMIT");
  }
}
