import type { NextRequest } from "next/server";
import { crossSite, seeOther, smallForm, withQuery } from "@/server/http";
import { getSession } from "@/server/session";
import { createReport } from "@/server/submissions";
import { takeUpload } from "@/server/uploads";

/**
 * Report a problem with a product (F17); reviewed in the queue. The optional photo was
 * uploaded straight to private storage; this form carries only its ticket (`photo`).
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  if (!session.onboarded) return seeOther("/onboarding");
  const fields = await smallForm(request);
  if (!fields) return seeOther("/submissions?e=report");
  const productId = fields.productId ?? "";
  const back = (e: string) => seeOther(withQuery("/report", { product: /^[a-zA-Z0-9-]{2,80}$/.test(productId) ? productId : undefined, e }));
  let photo: Buffer | null = null;
  if (fields.photo) {
    photo = await takeUpload(session, fields.photo);
    if (!photo) return back("upload");
  }
  const r = await createReport(session, { productId, kind: fields.kind ?? "", note: fields.note ?? "", photo });
  if (!r.ok) return back(r.code);
  return seeOther("/submissions?m=report_sent");
}
