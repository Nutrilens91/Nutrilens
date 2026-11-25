import type { NextRequest } from "next/server";
import { verifyEmail } from "@/server/auth";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";

/** POST from the /verify-email confirm page (a GET link alone could be consumed by email link scanners). */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await verifyEmail(f.token, f.password);
  if (r.ok) return seeOther("/onboarding");
  // A weak password goes back to the same page; the link hasn't been used up.
  if (r.code === "weak_password") return seeOther(withQuery("/verify-email", { token: (f.token ?? "").slice(0, 400), e: "weak_password" }));
  return seeOther("/sign-in?e=bad_token");
}

/**
 * Emails sent before the link was fixed pointed here. Send them to the confirm page; the
 * token is not used up, so the confirm-by-button protection still holds.
 */
export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token")?.slice(0, 400);
  return seeOther(withQuery("/verify-email", { token }));
}
