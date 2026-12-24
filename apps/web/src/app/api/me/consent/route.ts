import type { NextRequest } from "next/server";
import { finishOnboarding, grantConsent, withdrawConsent } from "@/server/dal";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * grant | skip (onboarding: general ratings only) | withdraw (deletes health data), and the
 * separate recommendation opt-in: rec_grant | rec_withdraw (deletes the person's recommendation events),
 * and the separate opt-in to advice written by AI: ai_grant | ai_withdraw.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const f = await formFields(request);
  switch (f.action) {
    case "grant":
      // The person must tick the box themselves: it is never pre-ticked (loophole P1).
      if (f.agree !== "yes") return seeOther(session.onboarded ? "/profile?e=consent" : "/onboarding?e=consent");
      if (!(await grantConsent(session))) return seeOther("/onboarding?e=age");
      return seeOther(session.onboarded ? "/profile?m=consent_granted" : "/onboarding");
    case "skip":
      return seeOther((await finishOnboarding(session)) ? "/home" : "/onboarding?e=age");
    case "withdraw":
      await withdrawConsent(session);
      return seeOther("/profile?m=consent_withdrawn");
    case "rec_grant":
      // A second, separate tick, never pre-ticked: it is not part of the health consent.
      if (f.agreeRec !== "yes") return seeOther("/profile?e=rec_consent#privacy");
      if (!(await grantConsent(session, "recommendation_training"))) return seeOther("/onboarding?e=age");
      return seeOther("/profile?m=rec_consent_granted#privacy");
    case "rec_withdraw":
      await withdrawConsent(session, "recommendation_training");
      return seeOther("/profile?m=rec_consent_withdrawn#privacy");
    case "ai_grant":
      // A third, separate tick, never pre-ticked: sending a profile to the AI provider is its own choice.
      if (f.agreeAi !== "yes") return seeOther("/profile?e=ai_consent#privacy");
      if (!(await grantConsent(session, "ai_advice"))) return seeOther("/onboarding?e=age");
      return seeOther("/profile?m=ai_consent_granted#privacy");
    case "ai_withdraw":
      await withdrawConsent(session, "ai_advice");
      return seeOther("/profile?m=ai_consent_withdrawn#privacy");
    default:
      return seeOther("/profile");
  }
}
