import { randomUUID } from "node:crypto";
import type { Pool, PoolConnection, RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { getApiEnv, type ApiEnv } from "@/config/env";
import { qualifyTable } from "@/db/identifier";
import { getMySqlPool } from "@/db/mysql";
import { getRedisClient } from "@/redis/client";
import type { AuthUser } from "@smsystem/contracts/auth";
import { documentHash, emitTransactionEvent, runBusinessTransaction } from "@/services/transactions/business-transaction";

export const approvalSubjectTypeSchema = z.enum(["WO", "PR", "WOV", "WOV_ASSIGNMENT", "WAREHOUSE_REQUEST", "PO_REVISION", "STOCK_ADJUSTMENT", "PART_REPLACEMENT"]);
export type ApprovalSubjectType = z.infer<typeof approvalSubjectTypeSchema>;
export const approvalReferenceSchema = z.object({ subjectType: approvalSubjectTypeSchema, subjectId: z.string().trim().min(1).max(36) }).strict();
export type ApprovalReference = z.infer<typeof approvalReferenceSchema>;
export type ApprovalActor = AuthUser;
export interface ApprovalSubject extends ApprovalReference { documentVersion: number; documentHash: string }
export interface LockedApprovalDocument { version: number; makerId: string; document: unknown; amount?: string; currency?: string }
export interface ApprovalSubjectAdapter {
  lock(connection: PoolConnection, reference: ApprovalReference, actor: ApprovalActor): Promise<LockedApprovalDocument>;
  submit?(connection: PoolConnection, reference: ApprovalReference, actor: ApprovalActor, document: LockedApprovalDocument): Promise<LockedApprovalDocument>;
  authorizeDecision?(connection: PoolConnection, reference: ApprovalReference, actor: ApprovalActor, stage: ApprovalStage): Promise<void>;
  policy?(connection: PoolConnection, reference: ApprovalReference, document: LockedApprovalDocument): Promise<ApprovalPolicy>;
  prepareDecision?(run: ApprovalRun, actor: ApprovalActor, input: unknown, decision: "APPROVED" | "REJECTED"): Promise<Record<string, unknown>>;
  projectDocument?(document: unknown, stageData: Record<string, unknown>): unknown;
  onFinal?(connection: PoolConnection, reference: ApprovalReference, decision: "APPROVED" | "REJECTED", actor: ApprovalActor, stageData?: Record<string, unknown>): Promise<unknown>;
}
export interface ApprovalStage { code: string; permission: string; roleIds: number[]; employeeIds: string[]; requiredCount: number }
export interface ApprovalPolicy { version: string; hash: string; makerChecker: boolean; stages: ApprovalStage[] }
export interface ApprovalRun {
  runKey: string; subject: ApprovalSubject; makerId: string; document: unknown; policy: ApprovalPolicy;
  stageIndex: number; status: "PENDING" | "FINALIZING" | "TERMINAL";
  baseDocument?: unknown; stageData?: Record<string, unknown>;
  votes: Record<string, string[]>; finalDecision?: "APPROVED" | "REJECTED";
  finalizationToken?: string; finalizerId?: string; resultId?: string;
  decisionNotes?: Array<{ stageCode: string; actorId: string; decision: "APPROVED" | "REJECTED"; notes: string }>;
}
export interface ApprovalRedis {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options?: { NX?: boolean }): Promise<unknown>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

const typedColumns: Record<ApprovalSubjectType, string> = {
  WO: "wo_id", PR: "pr_id", WOV: "wov_id", WOV_ASSIGNMENT: "wov_assignment_id",
  WAREHOUSE_REQUEST: "request_id", PO_REVISION: "po_revision_id", STOCK_ADJUSTMENT: "adjustment_id", PART_REPLACEMENT: "part_replacement_id",
};
const keyFor = (runKey: string) => `approval:runtime:${runKey}`;
const subjectKey = (subject: ApprovalReference, version: number) => `approval:subject:${subject.subjectType}:${subject.subjectId}:${version}`;
const createRuntime = `local existing=redis.call('GET',KEYS[1]); if existing then return existing end
redis.call('SET',KEYS[2],ARGV[2],'NX'); redis.call('SET',KEYS[1],ARGV[1]); return ARGV[1]`;
const cleanupRuntime = `if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
redis.call('DEL',KEYS[1]); if redis.call('GET',KEYS[2]) == ARGV[2] then redis.call('DEL',KEYS[2]) end; return 1`;
const compareAndSet = `if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET',KEYS[1],ARGV[2]); return 1`;

export async function assertFinalApproval(connection: PoolConnection, subject: ApprovalSubject, env: Pick<ApiEnv, "CORE_DB_NAME"> = getApiEnv()): Promise<{ id: string }> {
  if(!Number.isSafeInteger(subject.documentVersion)||subject.documentVersion<1)throw new Error("APPROVAL_DOCUMENT_VERSION_INVALID");
  const column = typedColumns[approvalSubjectTypeSchema.parse(subject.subjectType)];
  const [rows] = await connection.query<RowDataPacket[]>(`SELECT id,final_decision,document_version,document_hash,subject_type
    FROM ${qualifyTable(env.CORE_DB_NAME, "sm_approval_results")} WHERE ${column}=?
    ORDER BY finalized_at DESC,id DESC LIMIT 1 FOR UPDATE`, [subject.subjectId]);
  const row = rows[0];
  if (!row || row.subject_type !== subject.subjectType || row.final_decision !== "APPROVED" ||
      Number(row.document_version) !== subject.documentVersion || row.document_hash !== subject.documentHash) throw new Error("FINAL_APPROVAL_REQUIRED");
  return { id: String(row.id) };
}

export function canApproveStage(actor: ApprovalActor, stage: ApprovalStage, makerId: string, makerChecker: boolean): boolean {
  return actor.permissions.includes(stage.permission) && (!makerChecker || actor.employeeId !== makerId) &&
    ((actor.roleId !== null && stage.roleIds.includes(actor.roleId)) || stage.employeeIds.includes(actor.employeeId));
}

export async function loadApprovalPolicy(connection: PoolConnection, env: Pick<ApiEnv, "CORE_DB_NAME">,
  reference: ApprovalReference, document: LockedApprovalDocument): Promise<ApprovalPolicy> {
  const [versions] = await connection.query<RowDataPacket[]>(`SELECT CAST(v.id AS CHAR) AS id,v.policy_hash,v.maker_checker
    FROM ${qualifyTable(env.CORE_DB_NAME, "sm_approval_workflow_versions")} v
    JOIN ${qualifyTable(env.CORE_DB_NAME, "sm_approval_workflows")} w ON w.id=v.workflow_id
    WHERE w.is_active=1 AND v.is_published=1 AND v.transaction_type=? AND v.effective_from<=UTC_TIMESTAMP(3)
      AND (v.effective_until IS NULL OR v.effective_until>UTC_TIMESTAMP(3)) ORDER BY v.id`, [reference.subjectType]);
  if (versions.length !== 1) throw new Error("APPROVAL_POLICY_NOT_CONFIGURED");
  const [steps] = await connection.query<RowDataPacket[]>(`SELECT step_code,stage_no,permission_code,role_id,employee_id,required_count,
    minimum_amount,maximum_amount,currency_code,condition_code FROM ${qualifyTable(env.CORE_DB_NAME, "sm_approval_workflow_steps")}
    WHERE workflow_version_id=? ORDER BY stage_no,id`, [versions[0].id]);
  if (!steps.length || steps.some(step => step.minimum_amount !== null || step.maximum_amount !== null || step.currency_code !== null || step.condition_code !== null)) {
    // shortcut: conditional commercial policy requires a reviewed evaluator, block rather than infer thresholds.
    throw new Error("APPROVAL_CONDITIONAL_POLICY_REQUIRES_REVIEW");
  }
  const stages: ApprovalStage[] = [];
  for (const step of steps) {
    const stage = { code: String(step.step_code), permission: String(step.permission_code), roleIds: step.role_id === null ? [] : [Number(step.role_id)],
      employeeIds: step.employee_id === null ? [] : [String(step.employee_id)], requiredCount: Number(step.required_count) };
    if ((!stage.roleIds.length && !stage.employeeIds.length) || !Number.isSafeInteger(stage.requiredCount) || stage.requiredCount < 1 || !stage.permission) throw new Error("APPROVAL_POLICY_INVALID");
    stages.push(stage);
  }
  const policy = { version: String(versions[0].id), makerChecker: Number(versions[0].maker_checker) === 1, stages };
  const hash = documentHash(policy);
  if (versions[0].policy_hash !== hash) throw new Error("APPROVAL_POLICY_HASH_MISMATCH");
  if (!document.makerId) throw new Error("APPROVAL_MAKER_REQUIRED");
  return { ...policy, hash };
}

export class ApprovalCoordinator {
  constructor(
    private readonly adapters: Partial<Record<ApprovalSubjectType, ApprovalSubjectAdapter>>,
    private readonly pool: Pick<Pool, "getConnection"> = getMySqlPool(),
    private readonly redisFactory: () => Promise<ApprovalRedis> = getRedisClient,
    private readonly env: ApiEnv = getApiEnv(),
    private readonly policyLoader = loadApprovalPolicy,
  ) {}

  private adapter(reference: ApprovalReference): ApprovalSubjectAdapter {
    const adapter = this.adapters[reference.subjectType];
    if (!adapter) throw new Error("APPROVAL_SUBJECT_UNAVAILABLE");
    return adapter;
  }

  private async policy(connection: PoolConnection, reference: ApprovalReference, document: LockedApprovalDocument): Promise<ApprovalPolicy> {
    const adapter = this.adapter(reference);
    const policy = adapter.policy ? await adapter.policy(connection, reference, document) : await this.policyLoader(connection, this.env, reference, document);
    const expectedHash = documentHash({ version: policy.version, makerChecker: policy.makerChecker, stages: policy.stages });
    if (!policy.stages.length || policy.hash !== expectedHash) throw new Error("APPROVAL_POLICY_HASH_MISMATCH");
    return policy;
  }

  // A committed request must remain a saved request when approval startup needs recovery.
  async startAfterCommit(reference:ApprovalReference,actor:ApprovalActor,expectedVersion?:number):Promise<string|null>{
    try{await this.start(reference,actor,expectedVersion);return null;}
    catch(error){
      if(error instanceof Error&&error.message==="APPROVAL_ALREADY_FINALIZED")return null;
      return error instanceof Error&&/^APPROVAL_[A-Z_]+$/u.test(error.message)?error.message:"APPROVAL_START_UNAVAILABLE";
    }
  }

  async start(referenceInput: ApprovalReference, actor: ApprovalActor, expectedVersion?: number): Promise<ApprovalRun> {
    const reference = approvalReferenceSchema.parse(referenceInput);
    const connection = await this.pool.getConnection();
    let locked: LockedApprovalDocument, policy: ApprovalPolicy;
    try {
      await connection.query("SET TRANSACTION ISOLATION LEVEL READ COMMITTED");
      await connection.beginTransaction();
      locked = await this.adapter(reference).lock(connection, reference, actor);
      if(!Number.isSafeInteger(locked.version)||locked.version<1)throw new Error("APPROVAL_DOCUMENT_VERSION_INVALID");
      if(expectedVersion!==undefined&&locked.version!==expectedVersion)throw new Error("APPROVAL_DOCUMENT_CHANGED");
      const submit = this.adapter(reference).submit;
      if (submit) locked = await submit(connection, reference, actor, locked);
      if(!Number.isSafeInteger(locked.version)||locked.version<1)throw new Error("APPROVAL_DOCUMENT_VERSION_INVALID");
      if (locked.makerId !== actor.employeeId) throw new Error("APPROVAL_SUBMIT_FORBIDDEN");
      const [finalized] = await connection.query<RowDataPacket[]>(`SELECT id FROM ${qualifyTable(this.env.CORE_DB_NAME, "sm_approval_results")}
        WHERE subject_type=? AND subject_id=? AND document_version=? LIMIT 1`, [reference.subjectType, reference.subjectId, locked.version]);
      if (finalized.length) throw new Error("APPROVAL_ALREADY_FINALIZED");
      const redis = await this.redisFactory();
      const existingKey = await redis.get(subjectKey(reference, locked.version));
      if (existingKey) {
        const raw = await redis.get(keyFor(existingKey));
        if (!raw) throw new Error("APPROVAL_RUNTIME_MISSING");
        const existing = JSON.parse(raw) as ApprovalRun;
        if (existing.makerId !== locked.makerId || documentHash(existing.baseDocument ?? existing.document) !== documentHash(locked.document)) throw new Error("APPROVAL_DOCUMENT_CHANGED");
        await connection.commit();
        return existing;
      }
      policy = await this.policy(connection, reference, locked);
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
    const subject = { ...reference, documentVersion: locked.version, documentHash: documentHash(locked.document) };
    const runKey = documentHash({ subject, policy: policy.hash });
    const run: ApprovalRun = { runKey, subject, makerId: locked.makerId, document: locked.document, baseDocument: locked.document, stageData: {}, policy, stageIndex: 0, status: "PENDING", votes: {} };
    const redis = await this.redisFactory();
    const selected = String(await redis.eval(createRuntime, { keys: [subjectKey(reference, locked.version), keyFor(runKey)], arguments: [runKey, JSON.stringify(run)] }));
    const existing = await redis.get(keyFor(selected));
    if (!existing) throw new Error("APPROVAL_RUNTIME_UNAVAILABLE");
    const frozen = JSON.parse(existing) as ApprovalRun;
    if (frozen.makerId !== locked.makerId || documentHash(frozen.baseDocument ?? frozen.document) !== subject.documentHash) throw new Error("APPROVAL_DOCUMENT_CHANGED");
    return frozen;
  }

  async findForSubject(referenceInput: ApprovalReference, actor: ApprovalActor): Promise<ApprovalRun> {
    const reference = approvalReferenceSchema.parse(referenceInput);
    const connection = await this.pool.getConnection();
    let current: LockedApprovalDocument;
    try {
      await connection.beginTransaction();
      current = await this.adapter(reference).lock(connection, reference, actor);
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
    let runKey:string|null;
    try{runKey=await (await this.redisFactory()).get(subjectKey(reference,current.version));}
    catch(error){const saved=await this.durable(reference,current.version,actor);if(saved)return saved;throw error;}
    if (!runKey) {
      const durable=await this.durable(reference,current.version,actor);
      if(durable)return durable;
      throw new Error("APPROVAL_RUNTIME_MISSING");
    }
    const run = await this.get(runKey, actor);
    if (run.subject.subjectType !== reference.subjectType || run.subject.subjectId !== reference.subjectId ||
        run.subject.documentVersion !== current.version || run.status!=="TERMINAL"&&documentHash(run.baseDocument ?? run.document) !== documentHash(current.document)) throw new Error("APPROVAL_DOCUMENT_CHANGED");
    return run;
  }

  async get(runKey: string, actor: ApprovalActor): Promise<ApprovalRun> {
    if (!/^[a-f0-9]{64}$/u.test(runKey)) throw new Error("INVALID_APPROVAL_RUN");
    let raw:string|null;
    try{raw=await (await this.redisFactory()).get(keyFor(runKey));}
    catch(error){const saved=await this.durable(runKey,null,actor);if(saved)return saved;throw error;}
    if (!raw) {
      const durable=await this.durable(runKey,null,actor);
      if(durable)return durable;
      throw new Error("APPROVAL_RUNTIME_MISSING");
    }
    const run = JSON.parse(raw) as ApprovalRun;
    await this.lockForRead(run.subject, actor);
    if (run.makerId !== actor.employeeId && !run.policy.stages.some(stage => canApproveStage(actor, stage, run.makerId, run.policy.makerChecker))) throw new Error("APPROVAL_READ_FORBIDDEN");
    return run;
  }

  private async lockForRead(reference: ApprovalReference, actor: ApprovalActor): Promise<LockedApprovalDocument> {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const current = await this.adapter(reference).lock(connection, reference, actor);
      await connection.commit();
      return current;
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  }

  private async durable(reference:ApprovalReference|string,version:number|null,actor:ApprovalActor):Promise<ApprovalRun|null>{
    const connection=await this.pool.getConnection();
    try{
      const byRun=typeof reference==="string";
      const [rows]=await connection.query<RowDataPacket[]>(`SELECT * FROM ${qualifyTable(this.env.CORE_DB_NAME,"sm_approval_results")} WHERE ${byRun?"workflow_run_key=?":"subject_type=? AND subject_id=? AND document_version=?"} LIMIT 1`,byRun?[reference]:[reference.subjectType,reference.subjectId,version]);
      if(!rows[0])return null;
      const row=rows[0],subject={subjectType:approvalSubjectTypeSchema.parse(row.subject_type),subjectId:String(row.subject_id),documentVersion:Number(row.document_version),documentHash:String(row.document_hash)};
      await connection.beginTransaction();
      await this.adapter(subject).lock(connection,subject,actor);
      await connection.commit();
      const snapshot=typeof row.approved_document_snapshot==="string"?JSON.parse(row.approved_document_snapshot):row.approved_document_snapshot;
      if(documentHash(snapshot)!==subject.documentHash)throw new Error("APPROVAL_DURABLE_HASH_MISMATCH");
      const evidence=typeof row.final_evidence==="string"?JSON.parse(row.final_evidence):row.final_evidence;
      return{runKey:String(row.workflow_run_key),subject,makerId:String(row.maker_employee_id),document:snapshot,policy:{version:String(row.workflow_version),hash:String(row.workflow_policy_hash),makerChecker:true,stages:[]},stageIndex:0,status:"TERMINAL",votes:{},finalDecision:row.final_decision,finalizationToken:String(row.finalization_token),finalizerId:String(row.finalized_by),resultId:String(row.id),...(evidence?.decisionNotes?{decisionNotes:evidence.decisionNotes}:{})};
    }catch(error){await connection.rollback();throw error;}
    finally{connection.release();}
  }

  async statusForSubject(referenceInput: ApprovalReference, actor: ApprovalActor) {
    const reference = approvalReferenceSchema.parse(referenceInput);
    const current = await this.lockForRead(reference, actor);
    let raw:string|null;
    try{const redis=await this.redisFactory();const runKey=await redis.get(subjectKey(reference,current.version));raw=runKey&&await redis.get(keyFor(runKey));}
    catch(error){const saved=await this.durable(reference,current.version,actor);if(saved)return{runKey:saved.runKey,subject:saved.subject,status:saved.status,stageCode:null,decision:saved.finalDecision??null,approvalStages:[] as string[],canApprove:false};throw error;}
    if (!raw) {
      const durable=await this.durable(reference,current.version,actor);
      if(durable)return{runKey:durable.runKey,subject:durable.subject,status:durable.status,stageCode:null,decision:durable.finalDecision??null,approvalStages:[],canApprove:false};
      throw new Error("APPROVAL_RUNTIME_MISSING");
    }
    const run = JSON.parse(raw) as ApprovalRun;
    if (run.subject.subjectType !== reference.subjectType || run.subject.subjectId !== reference.subjectId ||
        run.subject.documentVersion !== current.version) throw new Error("APPROVAL_DOCUMENT_CHANGED");
    if (run.status !== "TERMINAL" && documentHash(run.baseDocument ?? run.document) !== documentHash(current.document)) throw new Error("APPROVAL_DOCUMENT_CHANGED");
    return { runKey: run.runKey, subject: run.subject, status: run.status,
      stageCode: run.policy.stages[run.stageIndex]?.code ?? null, decision: run.finalDecision ?? null,
      approvalStages:run.policy.stages.map(stage=>stage.code),canApprove:run.status==="PENDING"&&canApproveStage(actor,run.policy.stages[run.stageIndex],run.makerId,run.policy.makerChecker) };
  }

  async decide(runKey: string, actor: ApprovalActor, decision: "APPROVED" | "REJECTED", input?: unknown): Promise<ApprovalRun> {
    if (decision !== "APPROVED" && decision !== "REJECTED") throw new Error("INVALID_APPROVAL_DECISION");
    const run = await this.get(runKey, actor);
    if (run.status === "TERMINAL") return run;
    const redis = await this.redisFactory();
    if (run.status === "FINALIZING") {
      if (run.finalizerId !== actor.employeeId) throw new Error("APPROVAL_FINALIZER_MISMATCH");
      return this.finalize(run, actor, redis);
    }
    const stage = run.policy.stages[run.stageIndex];
    if (!stage || !canApproveStage(actor, stage, run.makerId, run.policy.makerChecker)) throw new Error("APPROVAL_STAGE_FORBIDDEN");
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const current = await this.adapter(run.subject).lock(connection, run.subject, actor);
      if (current.version !== run.subject.documentVersion || documentHash(current.document) !== documentHash(run.baseDocument ?? run.document)) throw new Error("APPROVAL_DOCUMENT_CHANGED");
      await this.adapter(run.subject).authorizeDecision?.(connection, run.subject, actor, stage);
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
    const previous = JSON.stringify(run);
    const votes = run.votes[stage.code] ?? [];
    if (votes.includes(actor.employeeId)) return run;
    const note=input&&typeof input==="object"&&!Array.isArray(input)?(input as {notes?:unknown}).notes:undefined;
    if(note!=null&&(typeof note!=="string"||note.trim().length>2000))throw new Error("APPROVAL_NOTES_INVALID");
    const adapter = this.adapter(run.subject);
    if (adapter.prepareDecision) {
      run.stageData = await adapter.prepareDecision(run, actor, input, decision);
      run.document = adapter.projectDocument ? adapter.projectDocument(run.baseDocument, run.stageData) : run.document;
      run.subject.documentHash = documentHash(run.document);
    }
    run.votes[stage.code] = [...votes, actor.employeeId];
    if(typeof note==="string"&&note.trim())run.decisionNotes=[...(run.decisionNotes??[]),{stageCode:stage.code,actorId:actor.employeeId,decision,notes:note.trim()}];
    if (decision === "REJECTED" || run.votes[stage.code].length >= stage.requiredCount && run.stageIndex === run.policy.stages.length - 1) {
      run.status = "FINALIZING"; run.finalDecision = decision; run.finalizationToken = randomUUID(); run.finalizerId = actor.employeeId;
    } else if (run.votes[stage.code].length >= stage.requiredCount) run.stageIndex++;
    const updated = await redis.eval(compareAndSet, { keys: [keyFor(runKey)], arguments: [previous, JSON.stringify(run)] });
    if (Number(updated) !== 1) throw new Error("APPROVAL_CONCURRENT_UPDATE");
    return run.status === "FINALIZING" ? this.finalize(run, actor, redis) : run;
  }

  private async finalize(run: ApprovalRun, actor: ApprovalActor, redis: ApprovalRedis): Promise<ApprovalRun> {
    if (!run.finalizationToken || !run.finalDecision || run.finalizerId !== actor.employeeId) throw new Error("APPROVAL_FINALIZATION_INVALID");
    const { finalizationToken: token, finalDecision: decision } = run;
    const result = await runBusinessTransaction(this.pool, this.env, { operationKey: `approval:${token}`, businessEventKey: `approval:${run.runKey}`,
      operationType: "approval.finalize", actorId: actor.employeeId, request: { token, subject: run.subject, policy: run.policy.hash, decision,...(run.decisionNotes?.length?{decisionNotes:run.decisionNotes}:{}) } }, async (connection, operationId) => {
      const current = await this.adapter(run.subject).lock(connection, run.subject, actor);
      if(!Number.isSafeInteger(current.version)||current.version<1)throw new Error("APPROVAL_DOCUMENT_VERSION_INVALID");
      if (current.version !== run.subject.documentVersion || current.makerId !== run.makerId || documentHash(current.document) !== documentHash(run.baseDocument ?? run.document)) throw new Error("APPROVAL_DOCUMENT_CHANGED");
      const adapter = this.adapter(run.subject);
      const approvedDocument = adapter.projectDocument ? adapter.projectDocument(current.document, run.stageData ?? {}) : current.document;
      if (documentHash(approvedDocument) !== run.subject.documentHash) throw new Error("APPROVAL_DOCUMENT_CHANGED");
      const policy = run.policy;
      if (documentHash({ version: policy.version, makerChecker: policy.makerChecker, stages: policy.stages }) !== policy.hash) throw new Error("APPROVAL_POLICY_HASH_MISMATCH");
      if (!canApproveStage(actor, policy.stages[run.stageIndex], run.makerId, policy.makerChecker)) throw new Error("APPROVAL_STAGE_FORBIDDEN");
      await this.adapter(run.subject).authorizeDecision?.(connection, run.subject, actor, policy.stages[run.stageIndex]);
      if (decision === "APPROVED" && policy.stages.some(stage => new Set(run.votes[stage.code] ?? []).size < stage.requiredCount)) throw new Error("APPROVAL_QUORUM_NOT_MET");
      const id = randomUUID(), column = typedColumns[run.subject.subjectType];
      await connection.execute(`INSERT INTO ${qualifyTable(this.env.CORE_DB_NAME, "sm_approval_results")}
        (id,workflow_run_key,finalization_token,subject_type,subject_id,document_version,document_hash,workflow_version,
         workflow_policy_hash,final_decision,finalized_at,finalized_by,maker_employee_id,approved_document_snapshot,
         final_evidence,operation_id,${column}) VALUES (?,?,?,?,?,?,?,?,?,?,UTC_TIMESTAMP(3),?,?,?,?,?,?)`,
      [id, run.runKey, token, run.subject.subjectType, run.subject.subjectId, run.subject.documentVersion, run.subject.documentHash, policy.version,
        policy.hash, decision, actor.employeeId, run.makerId, JSON.stringify(approvedDocument),
        JSON.stringify({ policyHash: policy.hash, quorumSatisfied: decision === "APPROVED", stagesSatisfied: policy.stages.slice(0, decision === "APPROVED" ? run.stageIndex + 1 : run.stageIndex).map(stage => stage.code), finalizerId: actor.employeeId,...(run.decisionNotes?.length?{decisionNotes:run.decisionNotes}:{}) }), operationId, run.subject.subjectId]);
      await this.adapter(run.subject).onFinal?.(connection, run.subject, decision, actor, run.stageData);
      await emitTransactionEvent(connection, this.env, { eventType: "approval.finalized", aggregateReference: `${run.subject.subjectType}:${run.subject.subjectId}`,
        aggregateVersion: run.subject.documentVersion, payload: { resultId: id, decision, runKey: run.runKey } });
      await emitTransactionEvent(connection, this.env, { eventType: "notification.requested", aggregateReference: `${run.subject.subjectType}:${run.subject.subjectId}`,
        payload: { employeeIds: [run.makerId], title: `Approval ${run.subject.subjectType}`, body: `Keputusan akhir: ${decision}.`,
          data: { subjectType: run.subject.subjectType, subjectId: run.subject.subjectId, decision } } });
      return { id };
    });
    const terminal: ApprovalRun = { ...run, status: "TERMINAL", resultId: result.id };
    // MySQL is durable before cleanup; a failed cleanup replays with the frozen token.
    await redis.eval(cleanupRuntime, { keys: [keyFor(run.runKey),subjectKey(run.subject,run.subject.documentVersion)], arguments: [JSON.stringify(run),run.runKey] });
    return terminal;
  }
}
