import type { NextRequest } from "next/server";
import { resetPassword } from "@/server/auth";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await resetPassword({ token: f.token, password: f.password });
  if (r.ok) return seeOther("/home");
  return seeOther(r.code === "weak_password" ? withQuery("/reset-password", { token: f.token, e: r.code }) : "/forgot-password?e=bad_token");
}
