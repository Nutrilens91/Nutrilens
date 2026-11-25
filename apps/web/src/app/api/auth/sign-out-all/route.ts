import type { NextRequest } from "next/server";
import { crossSite, seeOther } from "@/server/http";
import { audit } from "@/server/ops";
import { endSession, getSession, revokeAllSessions } from "@/server/session";
import { clearOfflineData } from "../offline-signal";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const s = await getSession();
  if (s) {
    await revokeAllSessions(s.userId);
    await audit("auth.signout_all", { actorId: s.userId });
  }
  await endSession();
  return clearOfflineData(seeOther("/sign-in?m=signed_out_all"));
}
