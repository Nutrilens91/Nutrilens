import { NextResponse } from "next/server";
import { config } from "@/server/config";
import { OFF_FIXTURES } from "@/server/off-fixtures";

/**
 * DEV / E2E ONLY: stands in for the Open Food Facts API (set OFF_BASE_URL to …/dev/off).
 * 404 in a real production deployment.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  if (config.isProd && !config.e2e) return new NextResponse("Not found", { status: 404 });
  const code = (await params).file.replace(/\.json$/, "");
  const body = OFF_FIXTURES[code] ?? { status: 0, code, status_verbose: "product not found" };
  return NextResponse.json(body);
}
