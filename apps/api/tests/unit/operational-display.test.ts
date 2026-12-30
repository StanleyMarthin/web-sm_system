import { describe, expect, it } from "bun:test";
import { uppercaseOperationalData } from "@/lib/operational-display";
import { withOperationalDisplay } from "@/http/response";

describe("operational text display", () => {
  it("capitalizes operational names and notes across nested camelCase and snake_case payloads", () => {
    const source = { success: true, message: "Data loaded", data: {
      unitName: "MB Pagoda Mr. Didi", panel_name: "Dudukan jok RH", employeeName: "Jaka Sonjaya",
      rows: [{ jobDescription: "Pemasangan busa", note: "Periksa kembali", progressPercent: 25 }],
      notification: { title: "Tugas baru", message: "Periksa bagian bawah" },
      name_part: null, targetHours: 3, canStart: true,
    } };
    const actual = uppercaseOperationalData(source);
    expect(actual.message).toBe("Data loaded");
    expect(actual.data.unitName).toBe("MB PAGODA MR. DIDI");
    expect(actual.data.panel_name).toBe("DUDUKAN JOK RH");
    expect(actual.data.employeeName).toBe("JAKA SONJAYA");
    expect(actual.data.rows).toEqual([{ jobDescription: "PEMASANGAN BUSA", note: "PERIKSA KEMBALI", progressPercent: 25 }]);
    expect(actual.data.notification).toEqual({ title: "TUGAS BARU", message: "PERIKSA BAGIAN BAWAH" });
    expect(actual.data.name_part).toBe(null);
    expect(actual.data.canStart).toBe(true);
    expect(source.data.rows[0]!.jobDescription).toBe("Pemasangan busa");
  });

  it("preserves machine values, policy snapshots, structured notes and case-sensitive resources", () => {
    const policy = { steps: [{ name: "kp", permission_code: "REVIEW_TASK" }], hash: "abCd" };
    const source = { data: {
      id: "aB-cD", carId: "aB-cD", status: "onprogress", roleName: "mis", action: "start",
      token: "aBc.DeF", photoUrl: "https://media.test/AbC.jpg?sig=aB1",
      approval_policy: policy, roleProfile: { name: "mis", scopeBasis: "GLOBAL" },
      metadata: { name: "caseSensitiveField" },
      note: 'Lihat https://drive.google.com/AbCd?sig=xY dan User.Name@Example.com',
      validation_notes: '{"jobPlanDraft":{"status":"onprogress","note":"original text"}}',
      filename: "AbC.jpg", objectKey: "images/AbC.jpg", occurredAt: "2026-12-16T08:00:00+07:00",
    } };
    const actual = uppercaseOperationalData(source);
    expect(actual.data.note).toBe("LIHAT https://drive.google.com/AbCd?sig=xY DAN User.Name@Example.com");
    expect({ ...actual.data, note: source.data.note }).toEqual(source.data);
    expect(actual.data.approval_policy).toEqual(policy);
  });

  it("applies Unicode uppercase and remains idempotent", () => {
    const value = { description: "réparer straße", labels: ["unchanged enum"], instructions: ["Cek busa"] };
    const actual = uppercaseOperationalData(value);
    expect(actual.description).toBe("RÉPARER STRASSE");
    expect(actual.instructions).toEqual(["CEK BUSA"]);
    expect(actual.labels).toEqual(["unchanged enum"]);
    expect(uppercaseOperationalData(actual)).toEqual(actual);
  });

  it("covers operational instruction, monitoring, master-data and reference labels", () => {
    const data = {
      instructionText: "Periksa kembali", masterJobName: "Perakitan", jobTypeName: "Sanding",
      panelSectionName: "Senderan", panelCustomNote: "Bagian bawah", draftPanelCustomNote: "Lingkup kerja",
      actualMonitoringNote: "Cek kerataan", actualValidationNote: "Sudah rata", actualQcNote: "Perbaiki ujung",
      picName: "Agus R", headProjectName: "Piki", currentDivisionName: "Interior", sparepartName: "Busa",
      roleName: "kepala_divisi", folderName: "BeforePhotos", reasonCode: "revision_request",
    };
    const actual = uppercaseOperationalData(data);
    for (const [key, value] of Object.entries(data)) {
      expect(actual[key as keyof typeof actual]).toBe(["roleName", "folderName", "reasonCode"].includes(key) ? value : value.toUpperCase());
    }
  });

  it("keeps UUIDs, timestamps and filesystem paths exact inside operational notes", () => {
    const note = "Cek rh/lh, ref aB123456-12ab-34cd-56ef-123456789aBc jam 2026-12-16T08:00:00z file /tmp/Before/Photo.jpg dan C:\\Photos\\Before.jpg";
    expect(uppercaseOperationalData({ note }).note).toBe("CEK RH/LH, REF aB123456-12ab-34cd-56ef-123456789aBc JAM 2026-12-16T08:00:00z FILE /tmp/Before/Photo.jpg DAN C:\\Photos\\Before.jpg");
  });
});

describe("operational HTTP serialization", () => {
  it("formats direct JSON routes and retains security/CORS/cookie headers", async () => {
    const response = Response.json({ success: true, data: { jobdescription: "Fitting cover", core_id: "aBc-123" } }, {
      headers: { "access-control-allow-origin": "https://web.test", "x-request-id": "req-aBc", "set-cookie": "session=aBc; HttpOnly", etag: '"old"', "content-length": "999" },
    });
    const actual = await withOperationalDisplay(new Request("http://api.test/api/job-plan"), response);
    expect(await actual.json()).toEqual({ success: true, data: { jobdescription: "FITTING COVER", core_id: "aBc-123" } });
    expect(actual.headers.get("x-request-id")).toBe("req-aBc");
    expect(actual.headers.get("set-cookie")).toBe("session=aBc; HttpOnly");
    expect(actual.headers.get("access-control-allow-origin")).toBe("https://web.test");
    expect(actual.headers.get("etag")).toBe(null);
    expect(actual.headers.get("content-length")).toBe(null);
  });

  it("leaves auth, authorization configuration, errors and binary downloads untouched", async () => {
    for (const path of ["/api/auth/me", "/auth/login", "/api/roles", "/api/permissions"]) {
      const response = Response.json({ data: { name: "KeepCase", note: "KeepCase" } });
      expect(await withOperationalDisplay(new Request(`http://api.test${path}`), response)).toBe(response);
    }
    const failure = Response.json({ message: "Forbidden", data: { reason: "KeepCase" } }, { status: 403 });
    expect(await withOperationalDisplay(new Request("http://api.test/api/job-plan"), failure)).toBe(failure);
    const file = new Response(new Uint8Array([0, 1, 2, 255]), { headers: { "content-type": "application/octet-stream" } });
    expect(await withOperationalDisplay(new Request("http://api.test/api/countdown/download"), file)).toBe(file);
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual([0, 1, 2, 255]);
  });

  it("preserves invalid JSON and compressed response bodies without consuming their stream", async () => {
    for (const headers of [new Headers({ "content-type": "application/json" }), new Headers({ "content-type": "application/json", "content-encoding": "gzip" })]) {
      const response = new Response("invalid JSON", { headers });
      expect(await withOperationalDisplay(new Request("http://api.test/api/units"), response)).toBe(response);
      expect(await response.text()).toBe("invalid JSON");
    }
  });
});
