import { galleryPreviewUrl } from "@/modules/gallery/gallery-media";

export type CountdownEntryMode = "manual" | "upload";

export function resolveCountdownPhotoUrl(value: string): string | null {
  const source = value.trim();
  if (/[\\\u0000-\u001f]/u.test(source)) return null;
  if (/^\/(?!\/)/u.test(source)) return source;
  try {
    const url = new URL(source);
    if (url.username || url.password || !["http:", "https:"].includes(url.protocol)) return null;
    return galleryPreviewUrl(source);
  } catch {
    return null;
  }
}

export function resolveCountdownRevisionActions(input: {
  status: string;
  extensionRequestStatus: string | null;
  canRequestRevision: boolean;
  canApproveRevision: boolean;
  canApproveMoRevision: boolean;
}) {
  const active = input.status === "PLAN" || input.status === "PROSES";

  return {
    canRequest:
      input.canRequestRevision &&
      active &&
      input.extensionRequestStatus !== "REQUESTED" &&
      input.extensionRequestStatus !== "MO_REVIEW",
    canApprove:
      input.canApproveRevision && input.extensionRequestStatus === "REQUESTED",
    canApproveMo:
      input.canApproveMoRevision && input.extensionRequestStatus === "MO_REVIEW",
  };
}

export function resolveCountdownEntryMode(
  editorMode: "create" | "edit",
  selectedMode: CountdownEntryMode,
): CountdownEntryMode {
  return editorMode === "edit" ? "manual" : selectedMode;
}

export function buildCountdownExportParams(unitId: string, divisionId: string, status: string, taskCategory = "") {
  if (!unitId) return null;
  return {
    unitId,
    ...(divisionId ? { divisionId } : {}),
    ...(status ? { status } : {}),
    ...(taskCategory ? { taskCategory } : {}),
  };
}
