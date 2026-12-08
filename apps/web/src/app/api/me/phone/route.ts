import type { NextRequest } from "next/server";
import { requestPhoneAdd, verifyPhoneAdd } from "@/server/account-settings";
import { crossSite, formFields, seeOther, withQuery } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * Add a phone number to the signed-in account: action=request texts a code to the number,
 * action=verify checks it. The number waiting for its code is kept server-side with the code,
 * never in the URL.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const f = await formFields(request);
  const back = (q: Record<string, string>) => seeOther(`${withQuery("/profile", { ...q, in: "security" })}#security`);
  if (f.action === "verify") {
    const r = await verifyPhoneAdd(session, f.code);
    if (r.ok) return back({ m: "phone_added" });
    // A wrong code keeps the code form open; other outcomes start again.
    return back(r.code === "bad_code" || r.code === "rate_limited" ? { e: r.code, phone: "code" } : { e: r.code });
  }
  const r = await requestPhoneAdd(session, f.phone);
  return back(r.ok ? { m: "phone_code_sent", phone: "code" } : { e: r.code });
}
