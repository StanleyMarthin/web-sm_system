import { afterEach, expect, test } from "bun:test";
import { submitActualRecap } from "../../../../shared/api/monitoring/recap";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("recap materializes the worker actual before posting its id to the ledger", async () => {
  const requests: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(String(input));
    expect(init?.method).toBe("POST");
    expect(init?.credentials).toBe("include");
    if (requests.length === 1) {
      expect(JSON.parse(String(init?.body))).toEqual({ userId: "KD", commandId: "recap-1", expectedVersion: 7 });
      return Response.json({ success: true, data: { actualId: "ACT/1", version: 8, reused: false } });
    }
    return Response.json({ success: true, data: { ledgerId: "LEDGER-1", alreadySubmitted: false } });
  }) as typeof fetch;
  const receipt = await submitActualRecap({ planId: "PLAN/1", prepare: { userId: "KD", commandId: "recap-1", expectedVersion: 7 } });
  expect(requests).toEqual(["/api/job-plan-runtime/PLAN%2F1/recap", "/api/monitoring/actual/ACT%2F1/ledger"]);
  expect(receipt.ledgerId).toBe("LEDGER-1");
});

test("legacy actuals use the existing ledger endpoint directly and accept an existing receipt", async () => {
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls++;
    expect(String(input)).toBe("/api/monitoring/actual/LEGACY/ledger");
    return Response.json({ success: true, data: { ledgerId: "OLD-RECEIPT", alreadySubmitted: true } });
  }) as typeof fetch;
  expect((await submitActualRecap({ planId: "P", actualId: "LEGACY" })).alreadySubmitted).toBe(true);
  expect(calls).toBe(1);
});

test("a rejected or malformed preparation never submits the financial ledger", async () => {
  for (const payload of [{ success: false, message: "Aktual masih berjalan." }, { success: true, data: { version: 9 } }]) {
    let calls = 0;
    globalThis.fetch = (async () => { calls++; return Response.json(payload); }) as typeof fetch;
    await expect(submitActualRecap({ planId: "P", prepare: { userId: "KD", commandId: "retry", expectedVersion: 8 } })).rejects.toThrow();
    expect(calls).toBe(1);
  }
});

test("failed ledger submission can retry the same preparation command", async () => {
  const commands: string[] = [];
  let ledgerAttempts = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/recap")) {
      commands.push(JSON.parse(String(init?.body)).commandId);
      return Response.json({ success: true, data: { actualId: "ACT", version: 9, reused: commands.length > 1 } });
    }
    if (++ledgerAttempts === 1) return Response.json({ success: false, message: "Coba lagi" }, { status: 503 });
    return Response.json({ success: true, data: { ledgerId: "LEDGER", alreadySubmitted: true } });
  }) as typeof fetch;
  const request = { planId: "P", prepare: { userId: "KD", commandId: "same-command", expectedVersion: 8 } };
  await expect(submitActualRecap(request)).rejects.toThrow("Coba lagi");
  expect((await submitActualRecap(request)).alreadySubmitted).toBe(true);
  expect(commands).toEqual(["same-command", "same-command"]);
});
