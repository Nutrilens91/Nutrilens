import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/server/config";
import { crossSite } from "@/server/http";
import { getSession } from "@/server/session";
import { storage } from "@/server/storage";
import { quarantineKey, readTicket } from "@/server/uploads";

/**
 * DEV / E2E ONLY: stands in for the bucket's presigned PUT URL when STORAGE_DRIVER is local.
 * Enforces what the real presigned URL enforces (ticket, exact size and type) and writes to
 * the same quarantine/ key. 404 in a real production deployment, which must use S3/R2.
 */
export async function PUT(request: NextRequest) {
  if (config.isProd && !config.e2e) return new NextResponse("Not found", { status: 404 });
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return new NextResponse("Unauthorized", { status: 401 });
  const t = readTicket(session.userId, request.nextUrl.searchParams.get("t"));
  if (!t) return new NextResponse("Forbidden", { status: 403 });
  if ((request.headers.get("content-type") ?? "") !== t.type) return new NextResponse("Wrong content type", { status: 400 });
  const declared = Number(request.headers.get("content-length") ?? "-1");
  if (declared !== -1 && declared !== t.bytes) return new NextResponse("Wrong size", { status: 400 });
  const data = Buffer.from(await request.arrayBuffer());
  if (data.length !== t.bytes) return new NextResponse("Wrong size", { status: 400 });
  await storage().put(quarantineKey(t.id), data, t.type);
  return new NextResponse(null, { status: 200 });
}
