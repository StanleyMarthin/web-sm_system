import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { CountdownDetail } from "@smsystem/contracts/countdown";
import { CountdownDetailShell } from "@/modules/countdown/components/countdown-detail-shell";
import { CountdownTargetReductionForm } from "@/modules/countdown/components/countdown-target-reduction-dialog";
import { CountdownGallery, CountdownInformation } from "@/modules/countdown/components/countdown-information";
import { PartCountdownHistory } from "@/modules/units/components/part-countdown-history";
import { PartActivityDetail } from "@/modules/units/components/part-activity-detail";

mock.module("next/headers", () => ({
  headers: async () => new Headers({ cookie: "fixture=detail" }),
}));
mock.module("next/navigation", () => ({
  redirect: (url: string) => {
    throw Error(`redirect:${url}`);
  },
  useRouter: () => router,
  usePathname: () => "/countdown/CD-1",
  useSearchParams: () => new URLSearchParams(),
}));

const { default: CountdownDetailPage } = await import("@/app/(app)/countdown/[countdownId]/page");

const router: AppRouterInstance = {
  back() {},
  forward() {},
  refresh() {},
  push() {},
  replace() {},
  prefetch() {},
  bfcacheId: "synthetic",
};

function makeCountdown(overrides: Partial<CountdownDetail> = {}): CountdownDetail {
  return {
    countdownId: "CD-1",
    carId: "CAR-1",
    unitName: "Toyota Avanza B 1234 XY",
    customerName: "Budi",
    divisionId: 7,
    divisionName: "Body Repair",
    panelId: 12,
    panelName: "Pintu Depan Kanan",
    componentName: "Body",
    sectionName: "Sisi Kanan",
    taskCategory: "MAIN",
    jobTypeId: "JT-1",
    jobTypeName: "Ketok Halus",
    prerequisiteCoreId: null,
    refWoId: null,
    picPlan: "EMP-2",
    picName: "Andi",
    requiredGrade: "A",
    kpName: "KP Satu",
    kdName: "KD Satu",
    note: null,
    temuanAwal: "Penyok ringan",
    keterangan: "Prioritas bengkel",
    targetHoursInitial: 4,
    timeExtensionHours: 1.5,
    timeReductionHours: 1,
    targetHoursRevised: 4.5,
    totalActualHours: 5.25,
    remainingHours: 0,
    overrunHours: 0.75,
    workdayAlias: null,
    actualProgressPercent: 100,
    status: "PROSES",
    extensionRequestStatus: null,
    requestedExtensionHours: 0,
    requestedDeadline: null,
    revisionReason: null,
    countRevision: 2,
    startDate: "2026-12-10",
    deadlineDate: "2026-12-16",
    createdAt: "2026-12-10T08:00:00Z",
    updatedAt: "2026-12-14T08:00:00Z",
    isOverdue: false,
    details: [],
    revisionHistory: [
      {
        revisionId: "REV-1",
        countdownId: "CD-1",
        revisionType: "REDUCTION",
        reasonCode: "TARGET_REDUCTION",
        oldTargetHours: 4,
        newTargetHours: 3,
        deltaHours: -1,
        oldDeadlineDate: "2026-12-16",
        newDeadlineDate: "2026-12-16",
        reasonDetail: "Pekerjaan lebih singkat dari estimasi awal",
        changedBy: "EMP-KP",
        employeeName: "Raka KP",
        createdAt: "2026-12-14T02:00:00Z",
        referenceType: "JOB_PLAN",
        referenceId: "PLAN-1",
        approvalStatus: "APPROVED",
        status: "APPROVED",
      },
    ],
    ...overrides,
  };
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  globalThis.fetch = originalFetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("CountdownDetailShell target reduction & revision history UI", () => {
  it("keeps work description, steps, instructions, reasons and grade distinct", () => {
    const html = renderToStaticMarkup(<CountdownDetailShell userId="EMP-1" countdown={makeCountdown({
      workDescription: "Ratakan tepi bagian kiri", keterangan: "Catatan anggota: bahan menunggu",
      workSteps: [{ stepId: "STEP-1", position: 1, instruction: "Periksa bentuk busa" }],
      details: [{ detailId: "D-1", actualId: "A-1", entryType: "WORK", employeeId: "EMP-2", employeeName: "Andi",
        employeeRole: "OP_WORK", employeeGrade: "TK. I", workDate: "2026-12-30", startTime: "14:00", finishTime: "15:00",
        billedHours: null, rawDurationHours: 1, progressPercent: 20, taskStatus: "PENDING", instruction: "Instruksi KD: sanding sisi kiri",
        planNotes: "Alasan Plan: material baru datang", dailyNotes: "Catatan Aktual: tunggu lem", photos: [] }],
    })} />);
    for (const text of ["Ratakan tepi bagian kiri", "Periksa bentuk busa", "Instruksi KD: sanding sisi kiri", "Catatan Aktual: tunggu lem", "Alasan Plan: material baru datang", "TK. I", "PIC / Grade"]) expect(html).toContain(text);
    expect(html).not.toContain("OP_WORK");
  });
  it("uses the supplied work layout with time/gallery beside metadata/notes and full-width history", () => {
    const html = renderToStaticMarkup(<CountdownDetailShell countdown={makeCountdown()} userId="EMP-1" />);
    expect(html).toContain("Waktu pengerjaan");
    expect(html).toContain("Sisa jam · jam:menit");
    expect(html).toContain('aria-label="Detail pekerjaan"');
    expect(html).toContain('aria-label="Catatan Countdown"');
    expect(html).not.toContain('role="tablist"');
    expect(html.match(/role="progressbar"/g)).toHaveLength(1);
    expect(html.indexOf("Waktu pengerjaan")).toBeLessThan(html.indexOf("Riwayat pekerjaan Countdown"));
    for (const text of ["Ketok Halus", "Pintu Depan Kanan", "KP Satu", "KD Satu", "2026-12-16", "Prioritas bengkel", "Penyok ringan", "Riwayat perubahan target"]) expect(html).toContain(text);
  });
  it("shows full metadata without duplicate hours or notes in the side panel", () => {
    const information = renderToStaticMarkup(<CountdownInformation countdown={makeCountdown()} embedded />);
    for (const text of ["KP Satu", "KD Satu", "Grade", "Body Repair"]) expect(information).toContain(text);
    for (const text of ["Informasi lengkap", 'role="progressbar"', "Jam kerja Countdown", "Temuan awal"]) expect(information).not.toContain(text);
    const html = renderToStaticMarkup(<CountdownDetailShell countdown={makeCountdown()} userId="EMP-1" />);
    for (const value of ["Raka KP", "Pekerjaan lebih singkat dari estimasi awal", "04:00", "03:00", "-01:00"]) expect(html).toContain(value);
  });
  it("offers only the direct Plan form as a related creation action with permission and available work", () => {
    const ready = makeCountdown({ remainingHours: 4, status: "PLAN" });
    const html = renderToStaticMarkup(<CountdownDetailShell countdown={ready} userId="EMP-1" canCreatePlan />);
    expect(html).toContain('/job-plan?coreId=CD-1&amp;replan=1&amp;create=1');
    expect(html).toContain("Plan");
    for (const text of ["Aktivitas terkait", "Buat Draft", "Vendor WO", "Purchase Request", "Work Order"]) expect(html).not.toContain(text);
    for (const countdown of [makeCountdown({ status: "DONE", remainingHours: 4 }), makeCountdown({ status: "QC_READY", remainingHours: 4 }), makeCountdown({ remainingHours: 0 })]) {
      expect(renderToStaticMarkup(<CountdownDetailShell countdown={countdown} userId="EMP-1" canCreatePlan />)).not.toContain("/job-plan?");
    }
    expect(renderToStaticMarkup(<CountdownDetailShell countdown={ready} userId="EMP-1" />)).not.toContain("/job-plan?");
  });
  it("Part only renders the related Countdown summary, without detail popups, session expansion or revision controls", () => {
    const activity = { type: "COUNTDOWN" as const, id: "CD-1", title: "COUNTDOWN SUMMARY", status: "PROSES", date: "2026-12-22", url: "/countdown/CD-1", metadata: { picName: "PIC SUMMARY", divisionName: "INTERIOR", targetHours: 8, remainingHours: 4, totalActualHours: 4, progressPercent: 50 } };
    const html = renderToStaticMarkup(<table><tbody><PartCountdownHistory activity={activity} onSelect={() => { throw Error("Countdown should not open from Part"); }} /></tbody></table>);
    for (const text of ["COUNTDOWN SUMMARY", "PIC SUMMARY", "50%", "8:00", "4:00"]) expect(html).toContain(text);
    for (const text of ["<button", "aria-expanded", "Pangkas", "Revisi jam"]) expect(html).not.toContain(text);
    expect(renderToStaticMarkup(<PartActivityDetail activity={activity} />)).toBe("");
  });
  it("keeps the initial finding label visible when no finding has been entered", () => {
    const html = renderToStaticMarkup(<CountdownInformation countdown={makeCountdown({ temuanAwal: null })} />);
    expect(html).toContain("Temuan awal"); expect(html).toContain("Belum ada keterangan.");
  });
  it("shows its work history on Countdown, without activity draft forms or a redirect to Part", () => {
    const countdown = makeCountdown({ details: [{ detailId: "HISTORY-1", actualId: "ACTUAL-1", entryType: "ACTUAL", employeeId: "EMP-2", employeeName: "PIC HISTORY", employeeRole: null, workDate: "2026-12-22", startTime: "08:00", finishTime: "13:00", rawDurationHours: 4, billedHours: null, progressPercent: 50, taskStatus: "PROSES", dailyNotes: "Istirahat 1 jam sudah dikurangi.", photos: [] }] });
    const html = renderToStaticMarkup(<CountdownDetailShell countdown={countdown} userId="EMP-1" canRequestRevision canReduceTarget />);
    for (const text of ['id="riwayat-pekerjaan"', "Riwayat pekerjaan Countdown", "2026-12-22", "PIC HISTORY", "08:00", "13:00", "04:00", "50%", "Istirahat 1 jam sudah dikurangi.", "Ajukan tambahan waktu"]) expect(html).toContain(text);
    for (const text of ["Aktivitas terkait", "Buat Draft", "Draft Job Plan", "Lihat riwayat pekerjaan di detail Part"]) expect(html).not.toContain(text);
    expect(html.match(/Pangkas target/g)).toHaveLength(1);
    const empty = renderToStaticMarkup(<CountdownDetailShell countdown={makeCountdown({ panelId: null })} userId="EMP-1" />);
    expect(empty).toContain("Belum ada pemakaian jam yang tercatat pada Countdown ini.");
    const unknown = renderToStaticMarkup(<CountdownDetailShell countdown={{ ...countdown, details: [{ ...countdown.details[0], rawDurationHours: null }] }} userId="EMP-1" />);
    expect(unknown).toContain("Belum ditentukan");
  });
  it("compact information keeps four primary hours and omits duplicate notes and empty fields", () => {
    const html = renderToStaticMarkup(<CountdownInformation compact countdown={makeCountdown({ keterangan: "Keterangan sama", note: "Keterangan sama", kpName: null, kdName: null })} />);
    expect(html.match(/Keterangan sama/g)).toHaveLength(1);
    for (const label of ["Target awal", "Target berlaku", "Jam aktual", "Sisa jam", "Andi", "Penyok ringan"]) expect(html).toContain(label);
    for (const label of ["Tambahan waktu", "Pengurangan waktu", "Kelebihan waktu", "Belum ditentukan", "Grade"]) expect(html).not.toContain(label);
  });
  it("renders complete Countdown fields independently of the work history", () => {
    const html = renderToStaticMarkup(<CountdownInformation countdown={makeCountdown()} />);
    for (const text of ["Toyota Avanza B 1234 XY", "Pintu Depan Kanan", "Body Repair", "Ketok Halus", "Andi", "KP Satu", "KD Satu", "Temuan awal", "Penyok ringan", "Prioritas bengkel", "Target berlaku", "04:30", "05:15", "00:45", "2026-12-16"]) expect(html).toContain(text);
    expect(html).not.toContain("Riwayat pekerjaan");
    expect(html).not.toContain("Plan harian");
  });

  it("renders a documentation empty state without broken images", () => {
    const html = renderToStaticMarkup(<CountdownGallery countdown={makeCountdown()} />);
    expect(html).toContain("Belum ada foto yang tercatat untuk pekerjaan ini.");
    expect(html).not.toContain("<img");
  });

  it("uses proxied R2 images and keeps inaccessible photo records visible", () => {
    const countdown = makeCountdown({ details: [{ detailId: "DETAIL-1", actualId: "ACTUAL-1", entryType: "ACTUAL", employeeId: "EMP-2", employeeName: "Andi", employeeRole: null, workDate: "2026-12-22", startTime: "08:00", finishTime: "11:00", billedHours: null, progressPercent: 50, taskStatus: "PROSES", dailyNotes: "Catatan sesi", photos: [{ photoId: "P-1", type: "BEFORE", url: "https://pub-3792ac4272754b5b9019fe8659bfab84.r2.dev/test.jpg", caption: "Foto uji", uploader: "Andi", time: "2026-12-22" }] }] });
    const html = renderToStaticMarkup(<CountdownGallery countdown={countdown} />);
    expect(html).toContain("/api/proxy/image?url=");
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('aria-label="Lihat foto 1: Sebelum"');
    expect(html).not.toContain('role="dialog"');
    const invalid = structuredClone(countdown);
    invalid.details[0].photos[0].url = "javascript:alert(1)";
    const failed = renderToStaticMarkup(<CountdownGallery countdown={invalid} />);
    expect(failed).toContain("Foto belum dapat ditampilkan.");
    expect(failed).not.toContain('href="javascript:');
  });

  it("renders #revisi anchor, HH:mm summary, and Pangkas target button when canReduceTarget is granted", () => {
    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={router}>
        <CountdownDetailShell
          countdown={makeCountdown()}
          userId="EMP-KP"
          canRequestRevision
          canReduceTarget
        />
      </AppRouterContext.Provider>,
    );

    expect(html).toContain('id="revisi"');
    expect(html).toContain("Riwayat perubahan target");
    expect(html).toContain("Target awal");
    expect(html).toContain("04:00");
    expect(html).toContain("Tambahan");
    expect(html).toContain("01:30");
    expect(html).toContain("Pengurangan waktu");
    expect(html).toContain("01:00");
    expect(html).toContain("Jam aktual");
    expect(html).toContain("05:15");
    expect(html).toContain("Kelebihan waktu");
    expect(html).toContain("00:45");
    expect(html).toContain("Pangkas target");
  });

  it("hides Pangkas target when permission is absent, revision is pending, or status is terminal", () => {
    const noPermHtml = renderToStaticMarkup(
      <AppRouterContext.Provider value={router}>
        <CountdownDetailShell countdown={makeCountdown()} userId="EMP-1" canReduceTarget={false} />
      </AppRouterContext.Provider>,
    );
    expect(noPermHtml).not.toContain("Pangkas target");

    const pendingHtml = renderToStaticMarkup(
      <AppRouterContext.Provider value={router}>
        <CountdownDetailShell
          countdown={makeCountdown({ extensionRequestStatus: "REQUESTED" })}
          userId="EMP-KP"
          canReduceTarget
        />
      </AppRouterContext.Provider>,
    );
    expect(pendingHtml).not.toContain("Pangkas target");

    const doneHtml = renderToStaticMarkup(
      <AppRouterContext.Provider value={router}>
        <CountdownDetailShell
          countdown={makeCountdown({ status: "DONE" })}
          userId="EMP-KP"
          canReduceTarget
        />
      </AppRouterContext.Provider>,
    );
    expect(doneHtml).not.toContain("Pangkas target");
  });

  it("renders honest empty state when revisionHistory has no entries", () => {
    const html = renderToStaticMarkup(
      <AppRouterContext.Provider value={router}>
        <CountdownDetailShell
          countdown={makeCountdown({ revisionHistory: [], countRevision: 0 })}
          userId="EMP-1"
        />
      </AppRouterContext.Provider>,
    );

    expect(html).toContain("Belum ada riwayat revisi atau pemangkasan target.");
  });
});

describe("CountdownTargetReductionForm UI", () => {
  it("displays HH:mm current target/actual/remaining, SISA input, reason textarea, and Plan context", () => {
    const html = renderToStaticMarkup(
      <CountdownTargetReductionForm
        countdown={{
          countdownId: "CD-1",
          unitName: "Toyota Avanza",
          panelName: "Pintu Depan",
          jobTypeName: "Ketok Halus",
          targetHoursRevised: 4,
          totalActualHours: 1,
          remainingHours: 3,
        }}
        plan={{ planId: "PLAN-77", expectedVersion: 2, plannedMinutes: 180 }}
        onClose={() => {}}
      />,
    );

    expect(html).toContain("Pangkas Target Countdown");
    expect(html).toContain("04:00");
    expect(html).toContain("01:00");
    expect(html).toContain("03:00");
    expect(html).toContain("Sisa waktu baru (HH:mm)");
    expect(html).toContain("Alasan pemangkasan");
    expect(html).toContain("PLAN-77");
    expect(html).toContain("Simpan pemangkasan");
  });
});

describe("CountdownDetailPage server loader", () => {
  it.each([[false, false], [false, true], [true, false], [true, true]])("passes independent Plan/download permissions (%s, %s) to the shell", async (canCreatePlan, canDownloadPhotos) => {
    globalThis.fetch = (async (input) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/auth/me") {
        return Response.json({
          success: true,
          message: "ok",
          data: {
            user: {
              employeeId: "EMP-KP",
              fullName: "Raka KP",
              email: null,
              roleId: 2,
              roleName: "renamed-approver",
              divisionId: 7,
              divisionName: "Body Repair",
              grade: null,
              permissions: ["VIEW_COUNTDOWN", "COUNTDOWN_SUBMIT_APPROVAL", ...(canCreatePlan ? ["CREATE_TASK"] : []), ...(canDownloadPhotos ? ["GALLERY_DOWNLOAD"] : [])],
              scope: {
                canViewAllUnits: false,
                canViewAssignedUnits: true,
                divisionIds: [7],
                managedDivisionIds: [],
                unitIds: ["CAR-1"],
              },
            },
          },
        });
      }
      return Response.json({
        success: true,
        message: "Countdown detail ready",
        data: { countdown: makeCountdown() },
        canManage: false,
        canRequestRevision: false,
        canApproveRevision: false,
        canApproveMoRevision: false,
        canReduceTarget: true,
      });
    }) as typeof fetch;

    const element = await CountdownDetailPage({
      params: Promise.resolve({ countdownId: "CD-1" }),
    });
    const resolved = await (element.type as (props: typeof element.props) => Promise<JSX.Element>)(
      element.props,
    );
    expect(resolved.props.canReduceTarget).toBe(true);
    expect(resolved.props.canCreatePlan).toBe(canCreatePlan);
    expect(resolved.props.canDownloadPhotos).toBe(canDownloadPhotos);
  });
});
