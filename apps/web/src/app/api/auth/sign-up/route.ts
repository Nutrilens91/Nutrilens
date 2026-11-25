import type { NextRequest } from "next/server";
import { track } from "@/server/analytics";
import { signUp, signUpDirect } from "@/server/auth";
import { config } from "@/server/config";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  if (config.simpleAuth) {
    // Temporary direct sign-up: account created and signed in at once (see config.simpleAuth).
    const r = await signUpDirect({ email: f.email, password: f.password, invite: f.invite });
    track(r.ok ? "signup.requested" : r.code === "invite_required" ? "signup.invite_refused" : "signup.refused");
    return seeOther(r.ok ? "/onboarding" : withQuery("/sign-up", { e: r.code }));
  }
  // `invite` is only checked when the closed beta is on (BETA_INVITE_CODES; docs/beta-plan.md).
  const r = await signUp({ email: f.email, captcha: f["cf-turnstile-response"], invite: f.invite });
  // Counted the same whether or not the email is registered: the counter can't reveal that.
  track(r.ok ? "signup.requested" : r.code === "invite_required" ? "signup.invite_refused" : "signup.refused");
  // Same destination whether or not the email is registered (W11).
  return seeOther(r.ok ? "/check-email" : withQuery("/sign-up", { e: r.code }));
}
