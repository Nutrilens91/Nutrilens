import { NextResponse } from "next/server";
import { myLogCsv } from "@/server/dal";
import { json } from "@/server/http";
import { getSession } from "@/server/session";

/** The consumption log as CSV (F14). Cells are neutralised against spreadsheet formula injection. */
export async function GET() {
  const session = await getSession();
  if (!session) return json({ error: "unauthenticated" }, 401);
  const csv = await myLogCsv(session);
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(csv, {
    headers: {
      "Cache-Control": "private, no-store, max-age=0",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="nutrilens-log-${day}.csv"`,
    },
  });
}
