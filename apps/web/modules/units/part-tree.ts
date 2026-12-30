import { catalogComponentCodeSchema } from "@smsystem/contracts/unit-catalog";
import type { UnitPanelActivity, UnitPanelRecord } from "@smsystem/contracts/unit-panel";

export function primaryPartActivities(activities: UnitPanelActivity[]): UnitPanelActivity[] {
  return activities.filter(activity => activity.type !== "JOBDESC");
}

export function flattenParts(records: UnitPanelRecord[]): UnitPanelRecord[] {
  const parts = new Map<number, UnitPanelRecord>();
  function visit(record: UnitPanelRecord) {
    if (parts.has(record.id)) return;
    parts.set(record.id, record);
    record.children.forEach(visit);
  }
  records.forEach(visit);
  return [...parts.values()];
}

export function partGroupSummary(parts: UnitPanelRecord[]) {
  const totalHours = parts.reduce((sum, part) => sum + (part.totalHours ?? 0), 0);
  const remainingHours = parts.reduce((sum, part) => sum + (part.remainingHours ?? 0), 0);
  const totalActualHours = parts.every(part => part.totalActualHours !== undefined)
    ? parts.reduce((sum, part) => sum + (part.totalActualHours ?? 0), 0) : undefined;
  const progress = parts.length ? Math.round(totalHours > 0
    ? parts.reduce((sum, part) => sum + part.progressPercent * (part.totalHours ?? 0), 0) / totalHours
    : parts.reduce((sum, part) => sum + part.progressPercent, 0) / parts.length) : 0;
  const status = parts.length && parts.every(part => part.operationalStatus === "SELESAI") ? "Selesai"
    : parts.some(part => part.operationalStatus === "PROSES" || part.operationalStatus === "SELESAI") ? "Proses" : "Menunggu";
  return { count: parts.length, progress, status, totalHours, totalActualHours, remainingHours };
}

export function partMatchesSearch(part: UnitPanelRecord, parts: UnitPanelRecord[], query: string, seen = new Set<number>()): boolean {
  if (seen.has(part.id)) return false;
  const text = `${part.category} ${part.section} ${part.name} ${part.partNumber ?? ""} ${part.aliasName ?? ""}`.toLocaleLowerCase();
  const next = new Set(seen).add(part.id);
  return text.includes(query.trim().toLocaleLowerCase()) || parts.some(child => child.parentId === part.id && partMatchesSearch(child, parts, query, next));
}

export function buildPartTree(records: UnitPanelRecord[]) {
  const flat = flattenParts(records);
  const codes = catalogComponentCodeSchema.options;
  const categories = [...new Set(flat.map(part => part.category?.trim().toUpperCase() || "BELUM DITENTUKAN"))]
    .sort((a, b) => {
      const left = codes.indexOf(a as typeof codes[number]);
      const right = codes.indexOf(b as typeof codes[number]);
      return (left < 0 ? codes.length : left) - (right < 0 ? codes.length : right) || a.localeCompare(b);
    });
  return categories.map(category => {
    const parts = flat.filter(part => (part.category?.trim().toUpperCase() || "BELUM DITENTUKAN") === category);
    const sections = [...new Set(parts.map(part => part.section))].sort().map(section => {
      const children = parts.filter(part => part.section === section);
      return { section, parts: children, ...partGroupSummary(children) };
    });
    return { category, sections, parts, ...partGroupSummary(parts) };
  });
}

export function partHours(value: unknown): string {
  if ((typeof value !== "number" && typeof value !== "string") || (typeof value === "string" && !value.trim())) return "-";
  const hours = Number(value);
  if (!Number.isFinite(hours)) return "-";
  const minutes = Math.round(hours * 60);
  return `${minutes < 0 ? "-" : ""}${Math.floor(Math.abs(minutes) / 60)}:${String(Math.abs(minutes) % 60).padStart(2, "0")}`;
}
