import type { NextRequest } from "next/server";
import { requestPasswordReset } from "@/server/auth";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await requestPasswordReset({ email: f.email, captcha: f["cf-turnstile-response"] });
  return seeOther(r.ok ? "/check-email?for=reset" : withQuery("/forgot-password", { e: r.code }));
}
