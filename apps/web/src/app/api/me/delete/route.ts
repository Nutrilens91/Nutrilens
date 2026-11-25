import type { NextRequest } from "next/server";
import { deleteMyAccount } from "@/server/dal";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const f = await formFields(request);
  if (f.confirm !== "DELETE") return seeOther("/profile?e=confirm_delete");
  await deleteMyAccount(session);
  return seeOther("/?m=account_deleted");
}
