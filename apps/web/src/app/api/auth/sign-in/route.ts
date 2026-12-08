import type { NextRequest } from "next/server";
import { signInWithPassword } from "@/server/auth";
import { crossSite, formFields, seeOther } from "@/server/http";
import { safeNext, withNext } from "@/server/validate";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await signInWithPassword({ email: f.email, password: f.password });
  // The page you were going to survives a wrong password too (admin audit 2026-11-28, item 7).
  return seeOther(r.ok ? safeNext(f.next) : withNext("/sign-in", f.next, { e: r.code }));
}
