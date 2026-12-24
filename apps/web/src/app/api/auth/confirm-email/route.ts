import type { NextRequest } from "next/server";
import { confirmEmail } from "@/server/auth";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/** POST from the /confirm-email page. Works signed in or not: the link may be opened on another device. */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await confirmEmail(f.token);
  const signedIn = !!(await getSession());
  if (!r.ok) return seeOther(signedIn ? "/profile?e=bad_token&in=security#security" : "/sign-in?e=bad_token");
  return seeOther(signedIn ? "/profile?m=email_confirmed&in=security#security" : "/sign-in?m=email_confirmed");
}
