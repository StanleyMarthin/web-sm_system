import {
  panelMediaCollectionEnvelopeSchema,
  type PanelMediaDestination,
} from "@smsystem/contracts/panel-media";
import type { GalleryPhotoType } from "@smsystem/contracts/gallery";
import { getApiBaseUrl } from "@/shared/api/config/config";
import { createGalleryPhoto, uploadGalleryFile } from "@/shared/api/gallery/gallery";
import { mutateSpf, uploadSpfItemMedia } from "@/shared/api/spf/spf";
import { validateGalleryFile } from "@/modules/gallery/gallery-media";

export type PanelMediaScope =
  | { unitId: string; panelId: number }
  | { vendorId: string };

function panelPath(unitId: string, panelId: number) {
  return `${getApiBaseUrl()}/api/units/${encodeURIComponent(unitId)}/master-panels/${panelId}/media`;
}

async function readResponse(response: Response) {
  const body = await response.json().catch(() => null);
  if (!response.ok || body?.success === false)
    throw new Error(body?.message || body?.error?.message || "Foto belum bisa diproses. Coba lagi.");
  return body;
}

export async function fetchPanelMedia(scope: PanelMediaScope) {
  const url = "vendorId" in scope
    ? `${getApiBaseUrl()}/api/vendor/${encodeURIComponent(scope.vendorId)}/media`
    : panelPath(scope.unitId, scope.panelId);
  const response = await fetch(url, { credentials: "include", cache: "no-store" });
  return panelMediaCollectionEnvelopeSchema.parse(await readResponse(response)).data;
}

export async function savePanelMedia(input: {
  unitId: string;
  panelId: number | null;
  destination: PanelMediaDestination;
  photoType: GalleryPhotoType;
  caption?: string;
  file?: File;
  url?: string;
  mediaType?: "PHOTO" | "VIDEO";
}) {
  const { destination, photoType, caption, file } = input;
  if (!destination.canUpload) throw new Error(destination.reason || "Tujuan ini tidak dapat menerima foto.");
  if (file) validateGalleryFile(file);
  if (!file && !input.url) throw new Error("Pilih file atau masukkan link foto.");
  if (destination.source === "SPF") {
    const result = file
      ? await uploadSpfItemMedia(destination.sourceId, file, { caption })
      : await mutateSpf("item", {
          mode: "ADD_MEDIA_URL", item_id: destination.sourceId,
          media_url: input.url!, media_type: input.mediaType ?? "PHOTO", caption,
        });
    if (!result.success) throw new Error(result.message);
    return;
  }
  let url = input.url;
  if (destination.source === "JOBDESC") {
    if (file) {
      const upload = await uploadGalleryFile({ actualId: destination.sourceId, photoType, file });
      if (!upload.success) throw new Error(upload.message);
      url = upload.result.publicUrl;
    }
    const result = await createGalleryPhoto({ actualId: destination.sourceId, photoType, caption: caption?.trim() || null, photoUrl: url! });
    if (!result.success) throw new Error(result.message);
    return;
  }
  if (destination.source !== "VENDOR" && input.panelId === null) throw new Error("Panel tujuan tidak tersedia.");
  const base = destination.source === "VENDOR"
    ? `${getApiBaseUrl()}/api/vendor/${encodeURIComponent(destination.sourceId)}/media`
    : panelPath(input.unitId, input.panelId!);
  if (file) {
    const params = new URLSearchParams({ source: destination.source, sourceId: destination.sourceId, filename: file.name });
    const body = await readResponse(await fetch(`${base}/upload?${params}`, {
      method: "POST", credentials: "include", headers: { "Content-Type": file.type }, body: file,
    }));
    if (typeof body?.data?.publicUrl !== "string" || !URL.canParse(body.data.publicUrl))
      throw new Error("Respons unggah tidak valid.");
    url = body.data.publicUrl;
  }
  return readResponse(await fetch(base, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source: destination.source, sourceId: destination.sourceId, caption: caption?.trim() || null, url, mediaType: input.mediaType ?? (file?.type === "video/mp4" ? "VIDEO" : "PHOTO") }),
  }));
}
