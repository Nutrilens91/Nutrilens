import type { NextRequest } from "next/server";
import { crossSite, formFields, seeOther } from "@/server/http";
import { markRead } from "@/server/notifications";
import { getSession } from "@/server/session";

/** Mark one notification (id) or all of them (id=all) as read. Only ever the caller's own. */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const { id } = await formFields(request);
  const target = id === "all" ? "all" : /^\d{1,15}$/.test(id ?? "") ? Number(id) : null;
  if (target === null) return seeOther("/notifications?e=invalid_input");
  const r = await markRead(session, target);
  if (r === "rate_limited") return seeOther("/notifications?e=rate_limited");
  return seeOther("/notifications");
}
