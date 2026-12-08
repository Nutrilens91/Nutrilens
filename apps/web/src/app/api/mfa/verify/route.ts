import type { NextRequest } from "next/server";
import { verifyMfa } from "@/server/auth";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";
import { safeNext, withNext } from "@/server/validate";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  const f = await formFields(request);
  // The staff page you were going to is kept through a wrong code too (admin audit 2026-11-28).
  if (!session) return seeOther(withNext("/sign-in", withNext("/mfa", f.next, {}, "/admin")));
  if (session.role === "user") return seeOther("/home");
  const r = await verifyMfa(session, f.code);
  return seeOther(r.ok ? safeNext(f.next, "/admin") : withNext("/mfa", f.next, { e: r.code }, "/admin"));
}
