import type { NextRequest } from "next/server";
import { deleteMyHealthData } from "@/server/dal";
import { crossSite, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/** Delete my health data. Keeps the account; general ratings until needs are added again. */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  await deleteMyHealthData(session);
  return seeOther("/profile?m=health_deleted");
}
