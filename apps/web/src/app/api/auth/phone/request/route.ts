import type { NextRequest } from "next/server";
import { requestPhoneCode } from "@/server/auth";
import { config } from "@/server/config";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";

/** The number is kept in a short-lived HttpOnly cookie, not the URL (URLs end up in logs). */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await requestPhoneCode({ phone: f.phone, captcha: f["cf-turnstile-response"] });
  if (!r.ok) return seeOther(withQuery("/sign-in/phone", { e: r.code }));
  const res = seeOther("/sign-in/phone/code");
  res.cookies.set("nl_otp_phone", r.phone!, { httpOnly: true, secure: config.cookieSecure, sameSite: "lax", path: "/", maxAge: 600 });
  return res;
}
