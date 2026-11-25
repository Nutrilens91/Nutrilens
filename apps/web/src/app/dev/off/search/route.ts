import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/server/config";
import { offFixtureSearch } from "@/server/off-fixtures";

/**
 * DEV / E2E ONLY: stands in for Open Food Facts' search service (set OFF_SEARCH_URL to …/dev/off).
 * 404 in a real production deployment.
 */
export async function GET(req: NextRequest) {
  if (config.isProd && !config.e2e) return new NextResponse("Not found", { status: 404 });
  return NextResponse.json(offFixtureSearch((req.nextUrl.searchParams.get("q") ?? "").slice(0, 80)));
}
