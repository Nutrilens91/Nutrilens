import type { NextRequest } from "next/server";
import { signInWithPassword } from "@/server/auth";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";
import { safeNext } from "@/server/validate";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const f = await formFields(request);
  const r = await signInWithPassword({ email: f.email, password: f.password });
  return seeOther(r.ok ? safeNext(f.next) : withQuery("/sign-in", { e: r.code }));
}
