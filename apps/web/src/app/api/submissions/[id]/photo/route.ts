import type { NextRequest } from "next/server";
import { crossSite, seeOther, smallForm } from "@/server/http";
import { getSession } from "@/server/session";
import { replacePhoto } from "@/server/submissions";
import { takeUpload } from "@/server/uploads";

/** Replace one photo. The new photo was uploaded straight to private storage; this carries its ticket. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const id = (await params).id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return seeOther("/submissions");
  const fields = await smallForm(request);
  const slot = fields?.slot ?? "";
  const data = fields?.photo ? await takeUpload(session, fields.photo) : null;
  if (!data) return seeOther(`/submissions/${id}?e=photo`);
  const r = await replacePhoto(session, id, slot, data);
  return seeOther(`/submissions/${id}?${r.ok ? "m=photo_replaced" : "e=photo"}`);
}
