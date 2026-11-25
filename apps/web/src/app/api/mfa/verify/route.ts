import type { NextRequest } from "next/server";
import { verifyMfa } from "@/server/auth";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  if (session.role === "user") return seeOther("/home");
  const f = await formFields(request);
  const r = await verifyMfa(session, f.code);
  return seeOther(r.ok ? "/admin" : `/mfa?e=${r.code}`);
}
