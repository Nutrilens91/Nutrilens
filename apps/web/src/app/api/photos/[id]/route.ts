import { NextResponse } from "next/server";
import { getSession } from "@/server/session";
import { photoFor } from "@/server/submissions";

/**
 * Submission and report photos: only their owner and staff, never cached, never public (S3).
 * Someone else's photo gives the same 404 as a missing one.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession();
  if (!session) return new NextResponse("Not found", { status: 404 });
  const data = await photoFor(session, (await params).id);
  if (!data) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(data), {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "private, no-store, max-age=0",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
