import { beforeEach, expect, mock, test } from "bun:test";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import type { AuthService } from "@/services/auth/auth.service";

let contentType = "video/mp4";
let size = 128;
const reads: Array<{ Range?: string }> = [];
mock.module("@/config/env", () => ({ getApiEnv: () => ({
  R2_PUBLIC_URL: "https://fixture.r2.dev/media", R2_ENDPOINT_URL: "https://storage.invalid", R2_BUCKET_NAME: "test",
  R2_ACCESS_KEY_ID: "test", R2_SECRET_ACCESS_KEY: "test", WEB_ALLOWED_ORIGINS: [],
}) }));
mock.module("@/services/storage/r2.client", () => ({ getR2Client: () => ({ send: async (command: { input: { Range?: string } }) => {
  if (!(command instanceof GetObjectCommand)) return { ContentLength: size, ContentType: contentType };
  reads.push(command.input);
  let bytes = Uint8Array.from({ length: 128 }, (_, i) => i);
  const range = command.input.Range?.match(/^bytes=(\d+)-(\d+)$/u);
  if (range) bytes = bytes.slice(Number(range[1]), Number(range[2]) + 1);
  return { Body: { transformToWebStream: () => new Response(bytes).body } };
} }) }));
const { handleMediaProxyRoute, handleImageProxyRoute } = await import("@/routes/proxy/proxy.routes");
const auth = { getCurrentSession: async () => ({ user: { employeeId: "QA" } }) } as unknown as AuthService;
const request = (range?: string, target = "https://fixture.r2.dev/media/test.mp4") => new Request(`http://localhost/api/proxy/media?${new URLSearchParams({ url: target })}`, { headers: range ? { Range: range } : {} });
beforeEach(() => { contentType = "video/mp4"; size = 128; reads.length = 0; });

test("authenticated video stream supports full content and byte ranges for seeking", async () => {
  const full = await handleMediaProxyRoute(request(), auth);
  expect(full.status).toBe(200);
  expect(full.headers.get("content-type")).toBe("video/mp4");
  expect(full.headers.get("accept-ranges")).toBe("bytes");
  expect(full.headers.get("cache-control")).toContain("private");
  expect((await full.arrayBuffer()).byteLength).toBe(128);
  const partial = await handleMediaProxyRoute(request("bytes=16-31"), auth);
  expect(partial.status).toBe(206);
  expect(partial.headers.get("content-range")).toBe("bytes 16-31/128");
  expect(partial.headers.get("content-length")).toBe("16");
  expect(new Uint8Array(await partial.arrayBuffer())[0]).toBe(16);
  expect(reads[1].Range).toBe("bytes=16-31");
});

test("suffix and open-ended ranges are bounded by object length", async () => {
  expect((await handleMediaProxyRoute(request("bytes=-10"), auth)).headers.get("content-range")).toBe("bytes 118-127/128");
  expect((await handleMediaProxyRoute(request("bytes=100-"), auth)).headers.get("content-range")).toBe("bytes 100-127/128");
  expect((await handleMediaProxyRoute(request("bytes=100-1000"), auth)).headers.get("content-range")).toBe("bytes 100-127/128");
});

test("invalid or multiple ranges return 416 without fetching bytes", async () => {
  for (const value of ["bytes=128-", "bytes=20-10", "bytes=-0", "bytes=-", "bytes=0-1,4-5", "bytes=abc", "bytes=90071992547409930-"]) {
    const result = await handleMediaProxyRoute(request(value), auth);
    expect(result.status).toBe(416);
    expect(result.headers.get("content-range")).toBe("bytes */128");
  }
  expect(reads.length).toBe(0);
});

test("storage media proxy keeps session and exact configured URL boundaries", async () => {
  const missing = { getCurrentSession: async () => null } as unknown as AuthService;
  expect((await handleMediaProxyRoute(request(), missing)).status).toBe(401);
  expect((await handleMediaProxyRoute(request(undefined, "https://evil.test/test.mp4"), auth)).status).toBe(403);
  expect((await handleMediaProxyRoute(request(undefined, "https://fixture.r2.dev/other/test.mp4"), auth)).status).toBe(403);
  expect((await handleMediaProxyRoute(request(undefined, "https://fixture.r2.dev/media/bad%file.mp4"), auth)).status).toBe(400);
  expect(reads.length).toBe(0);
});

test("video has its own size cap and cannot pass through the image-only endpoint", async () => {
  expect((await handleImageProxyRoute(request(), auth)).status).toBe(415);
  size = 25 * 1024 * 1024 + 1;
  expect((await handleMediaProxyRoute(request(), auth)).status).toBe(413);
  contentType = "text/html"; size = 128;
  expect((await handleMediaProxyRoute(request(), auth)).status).toBe(415);
  contentType = "image/png";
  expect((await handleImageProxyRoute(request(), auth)).status).toBe(200);
});
