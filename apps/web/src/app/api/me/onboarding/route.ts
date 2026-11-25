import type { NextRequest } from "next/server";
import { track } from "@/server/analytics";
import { finishOnboarding, saveMyNeeds } from "@/server/dal";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  // The ticks travel with Finish (fix plan P4-06), so they are saved even when the last
  // autosave was cut off by the page changing. Without consent nothing is stored (as before).
  const f = await formFields(request);
  if (f.needs) {
    let needs: unknown = null;
    try {
      needs = JSON.parse(f.needs);
    } catch {
      needs = null;
    }
    if (needs) {
      const r = await saveMyNeeds(session, needs);
      if (r === "invalid") return seeOther("/onboarding?e=invalid_input");
    }
  }
  const done = await finishOnboarding(session);
  // A daily counter only: not who, and not whether they shared health needs (docs/analytics.md).
  if (done && !session.onboarded) track("onboarding.completed");
  return seeOther(done ? "/home" : "/onboarding?e=age");
}
