import type { NextRequest } from "next/server";
import { crossSite, formFields, seeOther } from "@/server/http";
import { setNotifyEmail } from "@/server/notifications";
import { getSession } from "@/server/session";

/** Turn email copies of notifications on or off (the in-app inbox always stays on). */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const { email } = await formFields(request);
  if (email !== "on" && email !== "off") return seeOther("/profile?e=invalid_input");
  const r = await setNotifyEmail(session, email === "on");
  if (r === "rate_limited") return seeOther("/profile?e=rate_limited");
  return seeOther("/profile#notifications");
}
