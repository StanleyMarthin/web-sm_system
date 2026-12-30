import type {
  WoApproveRequest,
  WoCommandIdentity,
  WoCreateRequest,
  WoGridQuery,
  WoLinkedCountdown,
  WoRecord,
  WoStatus,
  WoSummary,
} from "@smsystem/contracts/wo";
import type { AuditService } from "@/services/audit/audit.service";
import { DefaultAuditService } from "@/services/audit/audit.service";
import { TtlCache } from "@/lib/ttl-cache";
import { MySqlAuditRepository } from "@/repositories/audit/audit.repo";
import {
  MySqlWoRepository,
  type WoRepository,
} from "@/repositories/wo/wo.repo";
import type { WebSession } from "@/services/auth/session.service";
import { buildGridMeta } from "@/services/grid/paginate";
import { permissionCodes } from "@smsystem/permissions";
import { ApprovalCoordinator, type ApprovalRun } from "@/services/approval/approval.service";

interface WoListResult {
  data: WoRecord[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
  references: Awaited<ReturnType<WoRepository["listReferences"]>>;
  query: WoGridQuery;
  summary: WoSummary;
}

interface WoDetailResult {
  ticket: WoRecord;
  linkedCountdowns: WoLinkedCountdown[];
}

interface WoMutationResult {
  woId: string;
  status: WoStatus;
  linkedCountdownId?: string | null;
}

const WO_QUERY_CACHE_TTL_MS = 5_000;
const WO_REFERENCE_CACHE_TTL_MS = 60_000;
const woListCache = new TtlCache<WoListResult>(WO_QUERY_CACHE_TTL_MS);
const woReferenceCache = new TtlCache<
  Awaited<ReturnType<WoRepository["listReferences"]>>
>(WO_REFERENCE_CACHE_TTL_MS);

function buildWoScopeCacheKey(session: WebSession): string {
  return JSON.stringify({
    employeeId: session.user.employeeId,
    scope: session.user.scope,
  });
}

function buildWoQueryCacheKey(
  session: WebSession,
  query: WoGridQuery | { preset: string },
): string {
  return JSON.stringify({
    employeeId: session.user.employeeId,
    scope: session.user.scope,
    query,
  });
}

const WO_KD_QUEUE_STATUSES = new Set<WoStatus>([
  "OPEN",
  "SUBMITTED",
  "PENDING_TARGET_KD_APPROVAL",
]);

function targetDivisionIdsForSession(session: WebSession): Set<number> {
  return new Set(
    [
      session.user.divisionId,
      ...session.user.scope.divisionIds,
      ...session.user.scope.managedDivisionIds,
    ].filter(
      (value): value is number =>
        typeof value === "number" && Number.isFinite(value),
    ),
  );
}

function filterTargetKdQueue(
  session: WebSession,
  rows: WoRecord[],
): WoRecord[] {
  if (!session.user.permissions.includes(permissionCodes.woApprove))
    return rows;
  const divisionIds = targetDivisionIdsForSession(session);
  return rows.filter((row) => {
    if (!WO_KD_QUEUE_STATUSES.has(row.status)) return true;
    return row.toDivisionId !== null && divisionIds.has(row.toDivisionId);
  });
}

export interface WoService {
  list(session: WebSession, query: WoGridQuery): Promise<WoListResult>;
  listPendingApproval(session: WebSession): Promise<WoListResult>;
  listMyDivision(session: WebSession): Promise<WoListResult>;
  listUrgent(session: WebSession): Promise<WoRecord[]>;
  create(
    session: WebSession,
    input: WoCreateRequest,
  ): Promise<{ woId: string; woIds?: string[] }>;
  update(
    session: WebSession,
    woId: string,
    input: WoCreateRequest,
  ): Promise<{ woId: string }>;
  findDetail(session: WebSession, woId: string): Promise<WoDetailResult | null>;
  approve(
    session: WebSession,
    woId: string,
    input?: WoApproveRequest,
  ): Promise<WoMutationResult>;
  reject(
    session: WebSession,
    woId: string,
    reason: string,
  ): Promise<WoMutationResult>;
  markDone(session: WebSession, woId: string, identity?: WoCommandIdentity): Promise<WoMutationResult>;
  findLinkedCountdowns(
    session: WebSession,
    woId: string,
  ): Promise<WoLinkedCountdown[]>;
}

export class DefaultWoService implements WoService {
  constructor(
    private readonly repository: WoRepository = new MySqlWoRepository(),
    private readonly auditService: AuditService = new DefaultAuditService(
      new MySqlAuditRepository(),
    ),
    private readonly approvalRuntime?: Pick<ApprovalCoordinator, "start" | "findForSubject" | "decide" | "statusForSubject">,
  ) {}

  private approvals() {
    if (this.approvalRuntime) return this.approvalRuntime;
    const adapter = this.repository.getApprovalAdapter?.();
    if (!adapter) throw new Error("WO_TYPED_APPROVAL_REQUIRED");
    return new ApprovalCoordinator({ WO: adapter });
  }

  private resultForRun(woId: string, run: ApprovalRun): WoMutationResult {
    const status: WoStatus = run.status === "TERMINAL"
      ? run.finalDecision === "APPROVED" ? "APPROVED" : "REJECTED"
      : run.policy.stages[run.stageIndex]!.code as WoStatus;
    return { woId, status, linkedCountdownId: null };
  }

  private async projectApproval(session: WebSession, row: WoRecord): Promise<WoRecord> {
    if (["APPROVED", "REJECTED", "DONE", "CLOSED"].includes(row.status)) return row;
    const state = await this.approvals().statusForSubject({ subjectType: "WO", subjectId: row.woId }, session.user);
    return { ...row, status: (state.status === "TERMINAL" ? state.decision : state.stageCode ?? row.status) as WoStatus };
  }

  private getReferences(session: WebSession) {
    return woReferenceCache.getOrCreate(buildWoScopeCacheKey(session), () =>
      this.repository.listReferences({
        employeeId: session.user.employeeId,
        scope: session.user.scope,
      }),
    );
  }

  async list(session: WebSession, query: WoGridQuery): Promise<WoListResult> {
    return woListCache.getOrCreate(
      buildWoQueryCacheKey(session, query),
      async () => {
        const [listResult, references] = await Promise.all([
          this.repository.list({
            employeeId: session.user.employeeId,
            scope: session.user.scope,
            query,
          }),
          this.getReferences(session),
        ]);

        const rows = filterTargetKdQueue(session, await Promise.all(listResult.rows.map(row => this.projectApproval(session, row))));
        return {
          data: rows,
          meta: buildGridMeta(listResult.total, query.page, query.limit),
          references,
          query,
          summary: listResult.summary,
        };
      },
    );
  }

  async listPendingApproval(session: WebSession): Promise<WoListResult> {
    const query: WoGridQuery = {
      page: 1,
      limit: 25,
      search: "",
      sortBy: "requestDate",
      sortDirection: "desc",
      view: null,
      filters: [],
      viewMode: "active",
    };
    return woListCache.getOrCreate(
      buildWoQueryCacheKey(session, { preset: "pendingApproval" }),
      async () => {
        const [listResult, references] = await Promise.all([
          this.repository.listPendingApproval({
            employeeId: session.user.employeeId,
            scope: session.user.scope,
          }),
          this.getReferences(session),
        ]);

        return {
          data: filterTargetKdQueue(session, await Promise.all(listResult.rows.map(row => this.projectApproval(session, row)))),
          meta: buildGridMeta(listResult.total, query.page, query.limit),
          references,
          query,
          summary: listResult.summary,
        };
      },
    );
  }

  async listMyDivision(session: WebSession): Promise<WoListResult> {
    const query: WoGridQuery = {
      page: 1,
      limit: 25,
      search: "",
      sortBy: "requestDate",
      sortDirection: "desc",
      view: null,
      filters: [],
      viewMode: "active",
    };
    return woListCache.getOrCreate(
      buildWoQueryCacheKey(session, { preset: "myDivision" }),
      async () => {
        const [listResult, references] = await Promise.all([
          this.repository.listMyDivision({
            employeeId: session.user.employeeId,
            scope: session.user.scope,
          }),
          this.getReferences(session),
        ]);

        return {
          data: filterTargetKdQueue(session, await Promise.all(listResult.rows.map(row => this.projectApproval(session, row)))),
          meta: buildGridMeta(listResult.total, query.page, query.limit),
          references,
          query,
          summary: listResult.summary,
        };
      },
    );
  }

  async listUrgent(session: WebSession): Promise<WoRecord[]> {
    const rows = await this.repository.listUrgent({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
    });
    return filterTargetKdQueue(session, await Promise.all(rows.map(row => this.projectApproval(session, row))));
  }

  async create(
    session: WebSession,
    input: WoCreateRequest,
  ): Promise<{ woId: string; woIds?: string[] }> {
    const fromDivisionId = session.user.divisionId;
    if (!fromDivisionId) {
      throw new Error("MISSING_DIVISION");
    }

    const result = await this.repository.create(
      {
        actorId: session.user.employeeId,
        fromDivisionId,
      },
      input,
    );
    for (const woId of result.woIds ?? [result.woId]) {
      await this.approvals().start({ subjectType: "WO", subjectId: woId }, session.user);
    }
    woListCache.clear();

    return result;
  }

  async update(
    session: WebSession,
    woId: string,
    input: WoCreateRequest,
  ): Promise<{ woId: string }> {
    const detail = await this.findDetail(session, woId);
    if (!detail) throw new Error("WO_NOT_FOUND");
    if (!["OPEN", "SUBMITTED", "PENDING_TARGET_KD_APPROVAL"].includes(detail.ticket.status)) {
      throw new Error("WO_REVISION_REQUIRED");
    }
    const result = await this.repository.update(woId, input, session.user);
    await this.approvals().start({ subjectType: "WO", subjectId: woId }, session.user);
    woListCache.clear();
    return result;
  }

  async findDetail(
    session: WebSession,
    woId: string,
  ): Promise<WoDetailResult | null> {
    const ticket = await this.repository.findById({
      employeeId: session.user.employeeId,
      scope: session.user.scope,
      woId,
    });
    if (!ticket) {
      return null;
    }

    return {
      ticket: await this.projectApproval(session, ticket),
      linkedCountdowns: await this.repository.findLinkedCountdowns(woId),
    };
  }

  async approve(
    session: WebSession,
    woId: string,
    input: WoApproveRequest = {
      picId: null,
      estimatedHours: null,
      notes: null,
    },
  ): Promise<WoMutationResult> {
    const detail = await this.findDetail(session, woId);
    if (!detail) {
      throw new Error("WO_NOT_FOUND");
    }

    if (["APPROVED", "DONE", "CLOSED"].includes(detail.ticket.status)) {
      return { woId, status: detail.ticket.status, linkedCountdownId: detail.ticket.linkedCountdownId };
    }
    if (detail.ticket.status === "REJECTED") throw new Error("INVALID_STATUS_TRANSITION");
    const runtime = this.approvals();
    const run = await runtime.findForSubject({ subjectType: "WO", subjectId: woId }, session.user);
    const decided = await runtime.decide(run.runKey, session.user, "APPROVED", input);
    const result = this.resultForRun(woId, decided);
    if (decided.status === "TERMINAL") result.linkedCountdownId = (await this.repository.findLinkedCountdowns(woId))[0]?.coreId ?? null;
    woListCache.clear();

    return {
      woId,
      status: result.status,
      linkedCountdownId: result.linkedCountdownId ?? null,
    };
  }

  async reject(
    session: WebSession,
    woId: string,
    reason: string,
  ): Promise<WoMutationResult> {
    const detail = await this.findDetail(session, woId);
    if (!detail) {
      throw new Error("WO_NOT_FOUND");
    }

    if (detail.ticket.status === "REJECTED") return { woId, status: "REJECTED" };
    if (["APPROVED", "DONE", "CLOSED"].includes(detail.ticket.status)) throw new Error("INVALID_STATUS_TRANSITION");
    const runtime = this.approvals();
    const run = await runtime.findForSubject({ subjectType: "WO", subjectId: woId }, session.user);
    await runtime.decide(run.runKey, session.user, "REJECTED", { reason, notes: reason });
    woListCache.clear();

    return {
      woId,
      status: "REJECTED",
    };
  }

  async markDone(session: WebSession, woId: string, identity: WoCommandIdentity = {}): Promise<WoMutationResult> {
    const detail = await this.findDetail(session, woId);
    if (!detail) {
      throw new Error("WO_NOT_FOUND");
    }

    if (!["APPROVED", "DONE"].includes(detail.ticket.status)) {
      throw new Error("INVALID_STATUS_TRANSITION");
    }

    if (
      detail.linkedCountdowns.length === 0 ||
      !detail.linkedCountdowns.some((row) => row.status === "DONE")
    ) {
      throw new Error("COUNTDOWN_NOT_DONE");
    }

    if (!this.repository.markDone) throw new Error("WO_COMMAND_IDENTITY_REQUIRED");
    await this.repository.markDone(woId, identity, session.user);
    woListCache.clear();

    return {
      woId,
      status: "DONE",
    };
  }

  async findLinkedCountdowns(
    session: WebSession,
    woId: string,
  ): Promise<WoLinkedCountdown[]> {
    const detail = await this.findDetail(session, woId);
    if (!detail) {
      throw new Error("WO_NOT_FOUND");
    }

    return detail.linkedCountdowns;
  }
}
