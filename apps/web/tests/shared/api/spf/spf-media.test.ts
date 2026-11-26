import { expect, mock, test } from "bun:test";
import { uploadSpfItemMedia } from "../../../../shared/api/spf/spf";

test("SPF file upload forwards its editable caption with the existing media payload", async () => {
  const originalFetch = globalThis.fetch;
  const originalReader = globalThis.FileReader;
  const requests: Record<string, unknown>[] = [];
  globalThis.FileReader = class {
    result = "data:image/jpeg;base64,aGk=";
    onload: (() => void) | null = null;
    readAsDataURL() { this.onload?.(); }
  } as unknown as typeof FileReader;
  globalThis.fetch = mock(async (_input: string | URL | Request, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ success: true, data: { media_id: "media-1" } });
  }) as typeof fetch;
  try {
    const file = new File(["hi"], "photo.jpg", { type: "image/jpeg" });
    expect((await uploadSpfItemMedia("item-1", file, { caption: "  Overhaul Mesin_aft  " })).success).toBe(true);
    expect(requests[0]).toEqual({ mode: "UPLOAD_MEDIA", item_id: "item-1", file_name: "photo.jpg", mime_type: "image/jpeg", file_data: "aGk=", caption: "Overhaul Mesin_aft" });
    await uploadSpfItemMedia("item-1", file);
    expect(requests[1]).not.toHaveProperty("caption");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.FileReader = originalReader;
  }
});
