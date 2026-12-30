import { afterEach, describe, expect, it } from "bun:test";
import {
  reduceCountdownTarget,
  requestCountdownRevision,
} from "@/shared/api/countdown/countdown";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("countdown target reduction & monitoring revision API client", () => {
  it("posts target reduction payload and parses reduction result", async () => {
    const calls: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input, init) => {
      calls.push({
        url: String(input),
        method: String(init?.method ?? "GET"),
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return Response.json({
        success: true,
        message: "Target Countdown berhasil dipangkas.",
        data: {
          reduction: {
            countdownId: "CD-10",
            targetHours: 3,
            remainingHours: 2,
            planVersion: 2,
            reused: false,
          },
        },
      });
    }) as typeof fetch;

    const result = await reduceCountdownTarget("CD-10", {
      commandId: "red-cmd-1",
      remainingMinutes: 120,
      expectedTargetMinutes: 240,
      expectedActualMinutes: 60,
      reason: "Kurangi sisa ke 2 jam",
      plan: { planId: "PLAN-10", expectedVersion: 1 },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/api/countdown/CD-10/target-reduction");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.body).toEqual({
      commandId: "red-cmd-1",
      remainingMinutes: 120,
      expectedTargetMinutes: 240,
      expectedActualMinutes: 60,
      reason: "Kurangi sisa ke 2 jam",
      plan: { planId: "PLAN-10", expectedVersion: 1 },
    });

    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.reduction).toEqual({
        countdownId: "CD-10",
        targetHours: 3,
        remainingHours: 2,
        planVersion: 2,
        reused: false,
      });
    }
  });

  it("preserves 503 sync-pending saved=true metadata without faking success", async () => {
    globalThis.fetch = (async () =>
      Response.json(
        {
          success: false,
          message: "Target sudah tersimpan. Sinkronisasi saldo Tugas tertunda.",
          errorCode: "COUNTDOWN_BALANCE_SYNC_PENDING",
          data: { saved: true, commandId: "red-cmd-1" },
        },
        { status: 503 },
      )) as typeof fetch;

    const result = await reduceCountdownTarget("CD-10", {
      commandId: "red-cmd-1",
      remainingMinutes: 120,
      expectedTargetMinutes: 240,
      expectedActualMinutes: 60,
      reason: "Kurangi sisa ke 2 jam",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.status).toBe(503);
      expect(result.errorCode).toBe("COUNTDOWN_BALANCE_SYNC_PENDING");
      expect(result.data?.saved).toBe(true);
    }
  });

  it("sends sourceType MONITORING and referenceId planId when requesting extension from monitoring", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_input, init) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return Response.json({ success: true, message: "ok" });
    }) as typeof fetch;

    const result = await requestCountdownRevision("CD-20", {
      requestedHours: 2,
      requestedDeadline: "2026-12-20",
      reason: "Tambahan waktu pengerjaan panel",
      sourceType: "MONITORING",
      referenceId: "PLAN-20",
    });

    expect(result.success).toBe(true);
    expect(capturedBody).toEqual({
      requestedHours: 2,
      requestedDeadline: "2026-12-20",
      reason: "Tambahan waktu pengerjaan panel",
      sourceType: "MONITORING",
      referenceId: "PLAN-20",
    });
  });
});
