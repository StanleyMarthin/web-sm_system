import type { CountdownBoardRow } from "@smsystem/contracts/countdown";
import { formatDurationHHMM } from "@smsystem/contracts/job-plan-schedule";
import { formatCountdownStatus } from "./countdown-copy";

function escapeHtml(value: unknown): string {
  return String(value ?? "-").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function buildCountdownPrintHtml(rows: CountdownBoardRow[], context: { unit: string; division: string; search: string }) {
  const headers = ["Unit", "Komponen", "Panel / part", "Divisi", "Jobdesc", "Grade", "PIC", "Target", "Aktual", "Sisa", "Progres", "Mulai", "Deadline", "Status"];
  const body = rows.map((row) => `<tr>${[
    row.unitName, row.componentName, row.panelName, row.divisionName, row.jobTypeName,
    row.requiredGrade, row.picName ?? row.picPlan, formatDurationHHMM(row.targetHoursRevised),
    formatDurationHHMM(row.totalActualHours), formatDurationHHMM(row.remainingHours),
    `${row.actualProgressPercent}%`, row.startDate, row.deadlineDate, formatCountdownStatus(row.status),
  ].map((value) => `<td>${escapeHtml(value)}</td>`).join("")}</tr>`).join("");
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"><title>Countdown</title><style>
    @page { size: A4 landscape; margin: 8mm; }
    * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
    body { font-family: Arial, sans-serif; color: #111827; font-size: 8.5px; }
    h1 { background: #075f75; color: white; padding: 8px; text-align: center; font-size: 14px; }
    p { margin: 6px 0; }
    table { width: 100%; border-collapse: collapse; }
    thead { display: table-header-group; }
    tr { break-inside: avoid; }
    th { background: #75c9dd; border: 1px solid #13aee0; padding: 5px 4px; }
    td { border: 1px solid #62c4e8; padding: 4px 3px; overflow-wrap: anywhere; }
    td:nth-child(8), td:nth-child(9), td:nth-child(10), td:nth-child(11) { text-align: center; white-space: nowrap; }
  </style></head><body><h1>DAFTAR COUNTDOWN</h1>
  <p>Unit: ${escapeHtml(context.unit || "Semua unit")} · Divisi: ${escapeHtml(context.division || "Semua divisi")}</p>
  <p>${rows.length} data sesuai filter${context.search ? ` · Pencarian: ${escapeHtml(context.search)}` : ""}</p>
  <table><thead><tr>${headers.map((value) => `<th>${escapeHtml(value)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></body></html>`;
}
