import { describe, expect, it } from "bun:test";
import {
  buildCountdownExportParams,
  resolveCountdownPhotoUrl,
  resolveCountdownEntryMode,
  resolveCountdownRevisionActions,
} from "../../../modules/countdown/countdown-dialog";

describe("countdown dialog selection", () => {
  it("keeps editing in manual mode", () => {
    expect(resolveCountdownEntryMode("edit", "upload")).toBe("manual");
    expect(resolveCountdownEntryMode("create", "upload")).toBe("upload");
  });

  it("requires a unit and keeps optional export filters", () => {
    expect(buildCountdownExportParams("", "12", "DONE")).toBeNull();
    expect(buildCountdownExportParams("CAR-1", "", "")).toEqual({ unitId: "CAR-1" });
    expect(buildCountdownExportParams("CAR-1", "", "", "WO")).toEqual({ unitId: "CAR-1", taskCategory: "WO" });
    expect(buildCountdownExportParams("CAR-1", "12", "DONE")).toEqual({
      unitId: "CAR-1",
      divisionId: "12",
      status: "DONE",
    });
  });
});

describe("countdown revision actions", () => {
  it("offers a revision only for active work without a pending request", () => {
    expect(resolveCountdownRevisionActions({
      status: "PROSES",
      extensionRequestStatus: null,
      canRequestRevision: true,
      canApproveRevision: false,
      canApproveMoRevision: false,
    })).toEqual({ canRequest: true, canApprove: false, canApproveMo: false });

    expect(resolveCountdownRevisionActions({
      status: "DONE",
      extensionRequestStatus: null,
      canRequestRevision: true,
      canApproveRevision: false,
      canApproveMoRevision: false,
    }).canRequest).toBe(false);
  });

  it("routes requested and MO review decisions to the matching approver", () => {
    expect(resolveCountdownRevisionActions({
      status: "PROSES",
      extensionRequestStatus: "REQUESTED",
      canRequestRevision: true,
      canApproveRevision: true,
      canApproveMoRevision: false,
    })).toEqual({ canRequest: false, canApprove: true, canApproveMo: false });

    expect(resolveCountdownRevisionActions({
      status: "PROSES",
      extensionRequestStatus: "MO_REVIEW",
      canRequestRevision: true,
      canApproveRevision: true,
      canApproveMoRevision: true,
    })).toEqual({ canRequest: false, canApprove: false, canApproveMo: true });
  });
});

describe("countdown documentation URL", () => {
  it("allows HTTP and root-relative photos but rejects protocol-relative URLs", () => {
    expect(resolveCountdownPhotoUrl("https://cdn.example.com/work.jpg")).toBe("https://cdn.example.com/work.jpg");
    expect(resolveCountdownPhotoUrl("/uploads/work.jpg")).toBe("/uploads/work.jpg");
    expect(resolveCountdownPhotoUrl("https://drive.google.com/file/d/abc123/view?usp=drive_link")).toBe("https://drive.google.com/thumbnail?id=abc123&sz=w1600");
    expect(resolveCountdownPhotoUrl("//evil.example/work.jpg")).toBeNull();
    expect(resolveCountdownPhotoUrl("javascript:alert(1)")).toBeNull();
    expect(resolveCountdownPhotoUrl("/\\evil.example/work.jpg")).toBeNull();
    expect(resolveCountdownPhotoUrl("https://user:secret@example.com/work.jpg")).toBeNull();
  });

  it("routes R2 documentation through the existing authenticated image proxy", () => {
    const source = "https://pub-3792ac4272754b5b9019fe8659bfab84.r2.dev/UNIT/INTERIOR/photo.jpg";
    const result = new URL(resolveCountdownPhotoUrl(source)!);
    expect(result.pathname).toBe("/api/proxy/image");
    expect(result.searchParams.get("url")).toBe(source);
  });

  it("keeps Drive resource keys and supports query-based photo links", () => {
    expect(resolveCountdownPhotoUrl("https://drive.google.com/open?id=abc123&resourcekey=key-123"))
      .toBe("https://drive.google.com/thumbnail?id=abc123&sz=w1600&resourcekey=key-123");
    expect(resolveCountdownPhotoUrl("https://drive.google.com/file/d/bad%20id/view")).toBeNull();
  });
});
