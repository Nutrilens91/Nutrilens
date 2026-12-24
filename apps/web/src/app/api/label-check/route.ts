import type { NextRequest } from "next/server";
import { crossSite, json, seeOther, smallForm, withQuery } from "@/server/http";
import { checkHref, readLabelPhotos } from "@/server/label-check";
import type { OcrPhoto } from "@/server/ocr";
import { getSession } from "@/server/session";
import { takeUpload } from "@/server/uploads";

/**
 * Check a product from its label (label-check.ts), step 1: the photos were uploaded straight to
 * private storage by the browser; this form carries only their single-use tickets. Each photo
 * is taken out of quarantine (which deletes it there), read, and dropped. Nothing is stored.
 * JSON reply for the page's script (`Accept: application/json`), 303 otherwise.
 */

const SLOTS: readonly OcrPhoto["slot"][] = ["ingredients", "nutrition", "front"];
const NUTRITION_FIELDS = ["energyKcal", "energyKj", "fat", "saturates", "sugars", "salt", "sodium"] as const;

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
  const fail = (code: string, error: string, status = 422) => (wantsJson ? json({ error, code }, status) : seeOther(withQuery("/scan/label", { e: code })));
  const session = await getSession();
  if (!session) return wantsJson ? json({ error: "unauthenticated" }, 401) : seeOther("/sign-in");
  if (!session.onboarded) return wantsJson ? json({ error: "onboarding" }, 403) : seeOther("/onboarding");

  const fields = await smallForm(request);
  if (!fields?.photo_ingredients) return fail("photos_missing", "Add a photo of the ingredients list.", 400);

  const photos: { slot: OcrPhoto["slot"]; data: Buffer }[] = [];
  for (const slot of SLOTS) {
    const ticket = fields[`photo_${slot}`];
    if (!ticket) continue;
    const data = await takeUpload(session, ticket);
    if (!data) return fail("upload", `The ${slot} photo didn't finish uploading or has expired. Choose it again.`);
    photos.push({ slot, data });
  }

  const r = await readLabelPhotos(session, photos);
  if (!r.ok) return fail(r.code, r.error, r.code === "limit" ? 429 : 422);
  // The barcode that wasn't found travels with the reading, so the product can be added with it.
  const barcode = /^\d{8,14}$/.test(fields.barcode ?? "") ? fields.barcode! : "";
  const url = checkHref(r.fields, r.low, { read: r.read ? "1" : "0", ...(barcode ? { barcode } : {}) });
  if (!wantsJson) return seeOther(url);
  // What was read, for the scan screen to say before the result (label-check-form.tsx).
  const nutrition = NUTRITION_FIELDS.some((k) => !!r.fields[k]);
  return json({ url, ingredients: !!r.fields.ingredientsText, nutrition, unsure: r.low.length });
}
