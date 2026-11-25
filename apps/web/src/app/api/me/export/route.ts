import { NextResponse, type NextRequest } from "next/server";
import { exportMyData, scansToCsv } from "@/server/dal";
import { json } from "@/server/http";
import { getSession } from "@/server/session";

/** Download my data (NDPA right of access and portability). JSON by default; scans as CSV. */
export async function GET(request: NextRequest) {
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  const data = await exportMyData(session);
  if (!data) return json({ error: "not_found" }, 404);
  const day = new Date().toISOString().slice(0, 10);
  const common = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" };
  if (request.nextUrl.searchParams.get("format") === "csv") {
    return new NextResponse(scansToCsv(data.scans), {
      headers: { ...common, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="nutrilens-scans-${day}.csv"` },
    });
  }
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: { ...common, "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="nutrilens-data-${day}.json"` },
  });
}
