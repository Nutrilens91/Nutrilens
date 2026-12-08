import type { NextRequest } from "next/server";
import { track } from "@/server/analytics";
import { finishOnboarding, saveMyNeeds } from "@/server/dal";
import { crossSite, seeOther } from "@/server/http";
import { getSession } from "@/server/session";
import { needsFromFormEntries } from "@/server/validate";

/** The form body, or an empty one when it isn't a form (as formFields did). */
async function readForm(request: NextRequest): Promise<FormData> {
  const ct = request.headers.get("content-type") ?? "";
  if (!ct.includes("application/x-www-form-urlencoded") && !ct.includes("multipart/form-data")) return new FormData();
  try {
    return await request.formData();
  } catch {
    return new FormData();
  }
}

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  // The ticks travel with Finish (fix plan P4-06), so they are saved even when the last
  // autosave was cut off by the page changing. Without consent nothing is stored (as before).
  // With JavaScript the editor sends them as JSON in "needs"; without it, the editor's own
  // fields arrive as a plain form ("needsForm" marks that they are there).
  const form = await readForm(request);
  const json = form.get("needs");
  let needs: unknown = null;
  if (typeof json === "string" && json) {
    try {
      needs = JSON.parse(json.slice(0, 8192));
    } catch {
      needs = null;
    }
  } else if (form.get("needsForm") === "1") {
    needs = needsFromFormEntries(form.entries());
  }
  if (needs) {
    const r = await saveMyNeeds(session, needs);
    if (r === "invalid") return seeOther("/onboarding?e=invalid_input");
    if (r === "conflict") return seeOther("/onboarding?e=diabetes_conflict");
  }
  const done = await finishOnboarding(session);
  // A daily counter only: not who, and not whether they shared health needs (docs/analytics.md).
  if (done && !session.onboarded) track("onboarding.completed");
  return seeOther(done ? "/home" : "/onboarding?e=age");
}
