import { getApiBaseUrl } from "@/shared/api/config/config";

export type ApprovalSubjectType = "WO" | "PR" | "WOV" | "WOV_ASSIGNMENT" | "WAREHOUSE_REQUEST" | "PO_REVISION" | "STOCK_ADJUSTMENT" | "PART_REPLACEMENT";
export interface ApprovalReference { subjectType: ApprovalSubjectType; subjectId: string }
export interface ApprovalStatus {
  runKey: string; subject: ApprovalReference & { documentVersion: number; documentHash: string };
  status: "PENDING" | "FINALIZING" | "TERMINAL"; stageCode: string | null; decision: "APPROVED" | "REJECTED" | null;
}
export interface ApprovalRun {
  runKey: string; subject: ApprovalStatus["subject"]; status: ApprovalStatus["status"];
  policy: { version: string; stages: { code: string; requiredCount: number }[] };
  stageIndex: number; votes: Record<string, string[]>; finalDecision?: "APPROVED" | "REJECTED";
  canDecide: boolean; canReplay: boolean;
}
export class ApprovalRequestError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}
async function requestApproval<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}/api/approval/${path}`, { method: body ? "POST" : "GET", credentials: "include", cache: "no-store", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const payload = await response.json();
  if(!response.ok||!payload.success){
    const messages:Record<string,string>={APPROVAL_POLICY_NOT_CONFIGURED:"Alur persetujuan belum dikonfigurasi. Hubungi admin untuk memeriksa approver; dokumen tetap tersimpan.",APPROVAL_DOCUMENT_CHANGED:"Dokumen telah berubah. Muat ulang dan periksa versi terbaru sebelum mengajukan kembali.",APPROVAL_SUBMIT_FORBIDDEN:"Anda belum berwenang mengajukan dokumen ini secara resmi. Hubungi KD atau KP divisi.",APPROVAL_ACTOR_REVOKED:"Kewenangan Anda untuk tahap ini telah berubah. Hubungi penanggung jawab approval.",APPROVAL_RUNTIME_MISSING:"Alur persetujuan belum tersedia. Mulai kembali melalui pengaju yang berwenang; dokumen belum dianggap disetujui."};
    throw new ApprovalRequestError(messages[payload.errorCode]??(response.status>=500?"Layanan persetujuan belum dapat dihubungi. Dokumen tetap tersimpan; coba kembali nanti.":"Persetujuan belum dapat diproses. Periksa tahap, kewenangan, dan versi dokumen sebelum mencoba lagi."),response.status);
  }
  return payload.data as T;
}
export function fetchApprovalStatus(reference: ApprovalReference) { return requestApproval<ApprovalStatus>(`status?${new URLSearchParams({ ...reference })}`); }
export function fetchApprovalRun(runKey: string) { return requestApproval<ApprovalRun>(`runs/${encodeURIComponent(runKey)}`); }
export function startApproval(reference: ApprovalReference) { return requestApproval<ApprovalRun>("runs/start", reference); }
export function decideApproval(runKey: string, decision: "APPROVED" | "REJECTED", input?: unknown) { return requestApproval<ApprovalRun>(`runs/${encodeURIComponent(runKey)}/decisions`, { decision, input }); }
