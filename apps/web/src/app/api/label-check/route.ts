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
  if (!fields || !SLOTS.some((x) => fields[`photo_${x}`])) return fail("photos_missing", "Add a photo of the pack.", 400);

  // All at once: three fetches from storage one after another were most of the wait before the AI.
  const taken = await Promise.all(SLOTS.filter((slot) => fields[`photo_${slot}`]).map(async (slot) => ({ slot, data: await takeUpload(session, fields[`photo_${slot}`]!) })));
  const lost = taken.find((p) => !p.data);
  if (lost) return fail("upload", `The ${lost.slot} photo didn't finish uploading or has expired. Choose it again.`);
  const photos = taken.map((p) => ({ slot: p.slot, data: p.data! }));

  const r = await readLabelPhotos(session, photos);
  if (!r.ok) return fail(r.code, r.error, r.code === "limit" ? 429 : 422);
  // The barcode that wasn't found travels with the reading, so the product can be added with it.
  const barcode = /^\d{8,14}$/.test(fields.barcode ?? "") ? fields.barcode! : "";
  // Only the name could be read (a photo of the front): a rating by name, from the web and what is
  // usual for its kind. A label photo with nothing readable still goes to the page to type it in.
  const label = !!r.fields.ingredientsText || NUTRITION_FIELDS.some((k) => !!r.fields[k]);
  if (!label && !fields.photo_ingredients && !fields.photo_nutrition) {
    const { brand = "", name = "" } = r.fields;
    const called = (name.toLowerCase().includes(brand.toLowerCase()) ? name : `${brand} ${name}`).trim().slice(0, 80);
    if (called.length < 2) return fail("unreadable", "We couldn't read a name in that photo. Try again closer and in good light, or type the name.");
    const byName = withQuery("/check", { name: called, ...(barcode ? { barcode } : {}) });
    return wantsJson ? json({ url: byName, ingredients: false, nutrition: false, unsure: 0 }) : seeOther(byName);
  }
  const url = checkHref(r.fields, r.low, { read: r.read ? "1" : "0", ...(barcode ? { barcode } : {}) });
  if (!wantsJson) return seeOther(url);
  // What was read, for the scan screen to say before the result (label-check-form.tsx).
  const nutrition = NUTRITION_FIELDS.some((k) => !!r.fields[k]);
  return json({ url, ingredients: !!r.fields.ingredientsText, nutrition, unsure: r.low.length });
}
