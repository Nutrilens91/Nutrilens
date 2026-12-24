import type { NextRequest } from "next/server";
import { requestEmailConfirm } from "@/server/auth";
import { crossSite, seeOther, withQuery } from "@/server/http";
import { getSession } from "@/server/session";

/** "Confirm my email" on the profile page: emails a confirm link to the account's address. */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const r = await requestEmailConfirm(session);
  const q =
    r === "sent" ? { m: "email_confirm_sent" } : r === "already_confirmed" ? { m: "email_confirmed" } : r === "rate_limited" ? { e: "rate_limited" } : { e: "invalid_input" };
  return seeOther(`${withQuery("/profile", { ...q, in: "security" })}#security`);
}
