import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { JobPlanHoursTree } from "@/modules/job-plan/components/job-plan-hours-tree";
import type { JobPlanRuntimeDisplayRow } from "@/modules/job-plan/job-plan-planner";

const props = { rows: [], employees: [{ value: "H", label: "HARIS", divisionId: 12, divisionName: "INTERIOR" }],
  date: "2026-12-23", divisionFilter: "", loading: false, error: null, onRetry() {} };

test("hours viewing tree exposes expandable division and member with quota and shortfall", () => {
  const rows = [{ clientId: "J", employeeId: "J", employeeName: "JAKA", divisionId: 12, divisionName: "INTERIOR", taskDate: props.date, approvalState: "DRAFT", durationText: "01:00", startTime: "08:00", finishTime: "09:00" } as JobPlanRuntimeDisplayRow];
  const html = renderToStaticMarkup(<JobPlanHoursTree {...props} rows={rows} />);
  expect(html).toContain('aria-label="Jam kerja Plan per divisi dan anggota"');
  expect(html).toContain("INTERIOR");
  expect(html).toContain("HARIS");
  expect(html).toContain("Normal 00:00 / 08:00");
  expect(html).toContain("Belum ada Plan");
  expect(html).toContain("Kurang 08:00");
  expect(html.match(/<summary/g)).toHaveLength(3);
  expect(html).not.toContain("<input");
});

test("loading and failed fetch do not display stale fulfillment or empty rosters", () => {
  expect(renderToStaticMarkup(<JobPlanHoursTree {...props} loading />)).toContain("Memuat jam Plan");
  const failed = renderToStaticMarkup(<JobPlanHoursTree {...props} error="Plan belum bisa dimuat." />);
  expect(failed).toContain('role="alert"');
  expect(failed).toContain("Muat ulang jam kerja");
  expect(failed).not.toContain("Terpenuhi");
  expect(renderToStaticMarkup(<JobPlanHoursTree {...props} employees={[]} />)).toContain("Belum ada anggota atau Plan");
});
