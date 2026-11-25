import type { NextRequest } from "next/server";
import { crossSite, seeOther } from "@/server/http";
import { audit } from "@/server/ops";
import { endSession, getSession } from "@/server/session";
import { clearOfflineData } from "../offline-signal";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const s = await getSession();
  await endSession();
  if (s) await audit("auth.signout", { actorId: s.userId });
  return clearOfflineData(seeOther("/"));
}
