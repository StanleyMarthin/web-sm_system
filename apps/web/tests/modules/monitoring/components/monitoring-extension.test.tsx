import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MonitoringTaskRecord } from "@smsystem/contracts/monitoring";
import { MonitoringDetailDrawer } from "@/modules/monitoring/components/monitoring-shell";
import { CountdownRevisionRequestDialog } from "@/modules/countdown/components/countdown-revision-request-dialog";
import { canRequestExtensionFromMonitoring } from "@/modules/countdown/countdown-target-reduction";

function makeMonitoringRow(overrides: Partial<MonitoringTaskRecord> = {}): MonitoringTaskRecord {
  return {
    planId: "PLAN-100",
    coreId: "CD-100",
    countdownId: "CD-100",
    carId: "CAR-1",
    unitName: "Honda Civic B 9000 ZZ",
    customerName: "Siti",
    divisionId: 3,
    divisionName: "Painting",
    employeeId: "EMP-5",
    employeeName: "Tono",
    taskDate: "2026-12-14",
    panelName: "Bumper Depan",
    masterJobName: "Cat Ulang",
    jobDescription: "Cat Ulang Bumper",
    instructionText: "Ikuti standar warna",
    targetDailyHours: 2,
    targetTotalHours: 4,
    planStatus: "APPROVED",
    approvalState: "APPROVED",
    ledgerState: "MATERIALIZED",
    version: 2,
    syncStatus: "SYNCED",
    dataSource: "V2_SHADOW",
    actualStatus: "onprogress",
    executionStatus: "ONPROGRESS",
    executionState: "RUNNING",
    countdownStatus: "PROSES",
    masterPanelId: 5,
    countdownDeadline: "2026-12-15",
    countdownTargetHours: 4,
    countdownRemainingHours: 0,
    progressPercent: 80,
    totalActualHours: 4,
    remainingHours: 0,
    latestStartTime: "08:00",
    latestFinishTime: null,
    latestBreakDurationMinutes: 0,
    actualStartTime: "08:00",
    actualBreakMinutes: 0,
    actualFinishTime: null,
    actualDurationHours: 4,
    actualMinutes: 240,
    inputSource: "MOBILE_TIMER",
    manualExecution: null,
    executionNote: null,
    executionSegments: [],
    activeSegmentStartedAt: "2026-12-14T08:00:00+07:00",
    actualId: "ACT-1",
    submittedToLedger: false,
    planStartTime: "08:00",
    planFinishTime: "10:00",
    qcStatus: "BELUM_QC",
    qcResult: "BELUM_QC",
    qcNotes: null,
    monitoringStatus: "ONPROGRESS",
    monitoringResult: null,
    isOvertime: false,
    isStarted: true,
    isSubmitted: false,
    hasDelayRisk: true,
    ...overrides,
  };
}

describe("Monitoring extension request UI", () => {
  it("shows Ajukan tambahan waktu in drawer only when PROSES/OP/ON_PROGRESS, regardless of remaining time when permission is granted", () => {
    const eligibleRow = makeMonitoringRow();
    const eligible = canRequestExtensionFromMonitoring(eligibleRow, true);
    expect(eligible).toBe(true);

    const eligibleHtml = renderToStaticMarkup(
      <MonitoringDetailDrawer
        row={eligibleRow}
        onClose={() => {}}
        canRequestExtension={eligible}
        onRequestExtension={() => {}}
      />,
    );
    expect(eligibleHtml).toContain("Ajukan tambahan waktu");
    expect(eligibleHtml).not.toContain("Kamera Dokumentasi");

    const notExhausted = canRequestExtensionFromMonitoring(
      makeMonitoringRow({ countdownRemainingHours: 1, remainingHours: 1 }),
      true,
    );
    expect(notExhausted).toBe(true);
    const withRemainingHtml = renderToStaticMarkup(
      <MonitoringDetailDrawer
        row={makeMonitoringRow({ countdownRemainingHours: 1, remainingHours: 1 })}
        onClose={() => {}}
        canRequestExtension={notExhausted}
        onRequestExtension={() => {}}
      />,
    );
    expect(withRemainingHtml).toContain("Ajukan tambahan waktu");
  });

  it("renders shared CountdownRevisionRequestDialog with MONITORING context", () => {
    const html = renderToStaticMarkup(
      <CountdownRevisionRequestDialog
        open
        countdown={{
          countdownId: "CD-100",
          unitName: "Honda Civic B 9000 ZZ",
          panelName: "Bumper Depan",
          jobTypeName: "Cat Ulang",
          targetHoursRevised: 4,
          remainingHours: 0,
          deadlineDate: "2026-12-15",
        }}
        sourceType="MONITORING"
        referenceId="PLAN-100"
        onClose={() => {}}
      />,
    );

    expect(html).toContain("Ajukan Tambahan Waktu");
    expect(html).toContain("Diajukan dari Monitoring dan masuk ke alur persetujuan Countdown.");
    expect(html).toContain("Kirim pengajuan");
  });
});
