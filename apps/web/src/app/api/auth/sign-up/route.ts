import type { NextRequest } from "next/server";
import { track } from "@/server/analytics";
import { signUp } from "@/server/auth";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  // `invite` is only checked when the closed beta is on (BETA_INVITE_CODES; docs/beta-plan.md).
  const r = await signUp({ email: f.email, captcha: f["cf-turnstile-response"], invite: f.invite });
  // Counted the same whether or not the email is registered: the counter can't reveal that.
  track(r.ok ? "signup.requested" : r.code === "invite_required" ? "signup.invite_refused" : "signup.refused");
  // Same destination whether or not the email is registered (W11).
  return seeOther(r.ok ? "/check-email" : withQuery("/sign-up", { e: r.code }));
}
