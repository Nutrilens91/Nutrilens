import type { NextRequest } from "next/server";
import { changePassword } from "@/server/account-settings";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";
import { getSession } from "@/server/session";

/** Change password from the profile page (needs the current one; other devices are signed out). */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const f = await formFields(request);
  const r = await changePassword(session, { current: f.current, next: f.password });
  return seeOther(`${withQuery("/profile", r.ok ? { m: "password_changed", in: "security" } : { e: r.code, in: "security" })}#security`);
}
