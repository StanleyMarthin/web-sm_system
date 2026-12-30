import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ApprovalPanel } from "@/shared/ui/approval-panel";

const router: AppRouterInstance = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {}, bfcacheId: "synthetic" };

test("member recommendation does not render an official submission action", () => {
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}><ApprovalPanel reference={{ subjectType: "PR", subjectId: "canonical-pr" }} /></AppRouterContext.Provider>);
  expect(html).toContain("Muat status approval");
  expect(html).not.toContain("Ajukan PR resmi");
  expect(html).toContain("Rekomendasi anggota diajukan resmi oleh KD");
  expect(html).not.toContain("PENDING_ADV");
});

test("authorized operational submission remains distinct from commercial commitment", () => {
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={router}><ApprovalPanel reference={{ subjectType: "WOV", subjectId: "canonical-wov" }} canStart /></AppRouterContext.Provider>);
  expect(html).toContain("Ajukan WOV resmi");
  expect(html).toContain("Approval pengajuan belum mengotorisasi komitmen komersial");
});
