import * as bunTest from "bun:test";
import { rejects } from "node:assert/strict";
import { randomUUID } from "node:crypto";

const { afterEach, expect, test } = bunTest;
const mock = (bunTest as unknown as { mock: { module(name: string, factory: () => unknown): void } }).mock;
mock.module("@/config/env", () => ({ getApiEnv: () => ({ R2_PUBLIC_URL: "https://files.synthetic.test" }) }));
const { storeUploadTicket, validateUploadTicketForPublicUrl, consumeUploadTicketForPublicUrl } = await import("@/security/upload-ticket");
afterEach(() => { delete process.env.SM_TEST_MEMORY_UPLOAD_TICKETS; });

test("request attachment ownership validation survives rollback/retry and leaves existing consume semantics intact", async () => {
  process.env.SM_TEST_MEMORY_UPLOAD_TICKETS = "1";
  const nonce = randomUUID(), objectKey = `warehouse/requests/${nonce}.jpg`;
  const owner = { employeeId: "SYNTHETIC-UPLOADER", publicUrl: `https://files.synthetic.test/${objectKey}` };
  await storeUploadTicket({ nonce, objectKey, employeeId: owner.employeeId });
  await rejects(validateUploadTicketForPublicUrl({ ...owner, employeeId: "SYNTHETIC-OTHER" }), /INVALID_UPLOAD_TICKET/u);
  await rejects(validateUploadTicketForPublicUrl({ ...owner, publicUrl: `https://other.synthetic.test/${objectKey}` }), /INVALID_UPLOAD_TICKET/u);
  expect(await validateUploadTicketForPublicUrl(owner)).toBe(objectKey);
  expect(await validateUploadTicketForPublicUrl(owner)).toBe(objectKey);
  expect(await consumeUploadTicketForPublicUrl(owner)).toBe(objectKey);
  await rejects(validateUploadTicketForPublicUrl(owner), /INVALID_UPLOAD_TICKET/u);
});
