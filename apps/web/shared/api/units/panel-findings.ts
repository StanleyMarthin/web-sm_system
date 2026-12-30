import { panelFindingsEnvelopeSchema, type PanelFindingInput } from "@smsystem/contracts/panel-finding";
import { getApiBaseUrl } from "@/shared/api/config/config";

async function read(response: Response) {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.success) throw Error(body?.message || "Temuan belum dapat diproses. Coba lagi.");
  return body;
}
const path = (unitId: string, panelId: number) => `${getApiBaseUrl()}/api/units/${encodeURIComponent(unitId)}/master-panels/${panelId}/findings`;
export async function fetchPanelFindings(unitId: string, panelId: number) {
  return panelFindingsEnvelopeSchema.parse(await read(await fetch(path(unitId, panelId), { credentials: "include", cache: "no-store" }))).data;
}
export async function savePanelFinding(unitId: string, panelId: number, input: PanelFindingInput) {
  return read(await fetch(path(unitId, panelId), { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) }));
}
