import type { NextRequest } from "next/server";
import { parseBarcode } from "@nutrilens/rules";
import { crossSite, json, seeOther, smallForm, withQuery } from "@/server/http";
import { verifyCaptcha } from "@/server/ops";
import { getSession } from "@/server/session";
import { createSubmission, SLOTS, type SubmitErrorCode } from "@/server/submissions";
import { takeUpload } from "@/server/uploads";

/**
 * Submit a product (F16): barcode + three photos. The photos were already uploaded straight
 * to private storage (quarantine) by the browser; this form carries only their single-use
 * tickets (`photo_front`, `photo_ingredients`, `photo_nutrition`), never photo bytes. Each is
 * taken out of quarantine and re-checked and re-encoded before it's kept (S3).
 * Bot check: Turnstile. JSON reply for the page's script (`Accept: application/json`), 303 otherwise.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const fail = (code: SubmitErrorCode, error: string, status = 422, extra: Record<string, string | undefined> = {}) =>
    wantsJson ? json({ error, code, productId: extra.product }, status) : seeOther(withQuery("/submit", { e: code, ...extra }));
  const session = await getSession();
  if (!session) return wantsJson ? json({ error: "unauthenticated" }, 401) : seeOther("/sign-in");
  if (!session.onboarded) return wantsJson ? json({ error: "onboarding" }, 403) : seeOther("/onboarding");

  const fields = await smallForm(request);
  if (!fields) return fail("photos_missing", "Add all three photos: the front, the ingredients and the nutrition table.", 400);
  if (!(await verifyCaptcha(fields["cf-turnstile-response"]))) return fail("captcha", "Please complete the security check and try again.", 400);

  const rawBarcode = (fields.barcode ?? "").trim();
  let barcode: string | null = null;
  if (rawBarcode) {
    const b = parseBarcode(rawBarcode);
    if (!b.ok) return fail("barcode", "The barcode isn't valid. Check the numbers.");
    barcode = b.gtin;
  }

  const tickets = SLOTS.map((slot) => ({ slot, ticket: fields[`photo_${slot}`] ?? "" }));
  if (tickets.some((t) => !t.ticket)) return fail("photos_missing", "Add all three photos: the front, the ingredients and the nutrition table.");
  const photos: { slot: string; data: Buffer }[] = [];
  for (const t of tickets) {
    const data = await takeUpload(session, t.ticket);
    if (!data) return fail("upload", `The ${t.slot} photo didn't finish uploading or has expired. Choose it again.`);
    photos.push({ slot: t.slot, data });
  }

  const r = await createSubmission(session, { barcode, photos });
  if (!r.ok) return fail(r.code, r.error, 422, { product: r.existingProductId, barcode: barcode ?? undefined });
  return wantsJson ? json({ url: `/submissions/${r.id}` }) : seeOther(`/submissions/${r.id}`);
}
