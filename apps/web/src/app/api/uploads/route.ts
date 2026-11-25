import type { NextRequest } from "next/server";
import { crossSite, json, readJson } from "@/server/http";
import { getSession } from "@/server/session";
import { issueUpload } from "@/server/uploads";

/**
 * A single-use ticket and presigned URL for uploading ONE photo straight to private storage
 * (see server/uploads.ts). Body: { contentType, bytes }. Photo bytes never come here.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return json({ error: "Please sign in again." }, 401);
  if (!session.onboarded) return json({ error: "onboarding" }, 403);
  const body = await readJson(request, 1024);
  if (body instanceof Response) return body;
  const b = (body ?? {}) as Record<string, unknown>;
  const r = await issueUpload(session, { contentType: b.contentType, bytes: b.bytes });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ ticket: r.ticket, url: r.url, headers: r.headers, expiresAt: r.expiresAt });
}
