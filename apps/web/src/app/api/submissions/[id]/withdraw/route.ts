import type { NextRequest } from "next/server";
import { crossSite, seeOther } from "@/server/http";
import { getSession } from "@/server/session";
import { withdrawSubmission } from "@/server/submissions";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  await withdrawSubmission(session, (await params).id);
  return seeOther("/submissions?m=withdrawn");
}
