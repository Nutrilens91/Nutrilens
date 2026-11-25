import type { NextRequest } from "next/server";
import { finishOnboarding, grantConsent, withdrawConsent } from "@/server/dal";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/** grant | skip (onboarding: general ratings only) | withdraw (deletes health data). */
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
    default:
      return seeOther("/profile");
  }
}
