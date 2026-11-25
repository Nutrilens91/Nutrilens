import type { NextRequest } from "next/server";
import { verifyPhoneCode } from "@/server/auth";
import { crossSite, formFields, seeOther } from "@/server/http";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await verifyPhoneCode({ phone: request.cookies.get("nl_otp_phone")?.value, code: f.code });
  if (!r.ok) return seeOther(r.code === "rate_limited" ? "/sign-in/phone/code?e=rate_limited" : "/sign-in/phone/code?e=bad_code");
  const res = seeOther("/home");
  res.cookies.delete("nl_otp_phone");
  return res;
}
