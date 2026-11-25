import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { isSameOrigin } from "./route-policy";

/** Shared helpers for route handlers. */

/** CSRF defence (W8): state-changing requests must come from our own pages. */
export function crossSite(request: NextRequest): NextResponse | null {
  if (isSameOrigin(request.headers.get("origin"), request.headers.get("host"))) return null;
  return new NextResponse("Cross-site request blocked", { status: 403 });
}

/** 303 to one of our own paths. Relative Location: never built from the Host header. */
export function seeOther(path: string): NextResponse {
  return new NextResponse(null, { status: 303, headers: { Location: path, "Cache-Control": "private, no-store" } });
}

export function withQuery(path: string, params: Record<string, string | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

export async function formFields(request: NextRequest): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const ct = request.headers.get("content-type") ?? "";
  if (!ct.includes("application/x-www-form-urlencoded") && !ct.includes("multipart/form-data")) return out;
  const form = await request.formData();
  for (const [k, v] of form.entries()) if (typeof v === "string") out[k] = v.slice(0, 4096);
  return out;
}

/**
 * A small url-encoded form, read with a hard size cap (the stream is cut off past it).
 * Multipart is refused, so routes using this never receive or parse file uploads: photos go
 * straight to private storage and the form carries only upload tickets (server/uploads.ts).
 * Returns null when the body is too large, the wrong type, or unreadable.
 */
export async function smallForm(request: NextRequest, maxBytes = 32_768): Promise<Record<string, string> | null> {
  if (!(request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) return null;
  if (Number(request.headers.get("content-length") ?? "0") > maxBytes) return null;
  if (!request.body) return {};
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const out: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(Buffer.concat(chunks).toString("utf8"))) out[k] = v.slice(0, 5000);
  return out;
}

/**
 * Reads a small JSON body. Requires `Content-Type: application/json`, which a cross-site
 * HTML form cannot send (defence in depth with the Origin check). Returns a Response on error.
 */
export async function readJson(request: NextRequest, maxBytes = 16_384): Promise<unknown | Response> {
  if (!(request.headers.get("content-type") ?? "").startsWith("application/json")) return json({ error: "json_required" }, 415);
  const text = await request.text();
  if (text.length > maxBytes) return json({ error: "too_large" }, 413);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return json({ error: "invalid" }, 400);
  }
}

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store, max-age=0" } });
}

/**
 * Multipart form with files (photo uploads). Refuses bodies over `maxBytes` before parsing
 * when the size is declared, and drops any file over the limit after parsing.
 */
export async function multipart(
  request: NextRequest,
  maxBytes: number,
): Promise<{ fields: Record<string, string>; files: Record<string, Buffer> } | null> {
  if (!(request.headers.get("content-type") ?? "").includes("multipart/form-data")) return null;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return null;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return null;
  }
  const fields: Record<string, string> = {};
  const files: Record<string, Buffer> = {};
  let total = 0;
  for (const [k, v] of form.entries()) {
    if (typeof v === "string") fields[k] = v.slice(0, 5000);
    else if (v.size > 0) {
      total += v.size;
      if (total > maxBytes) return null;
      files[k] = Buffer.from(await v.arrayBuffer());
    }
  }
  return { fields, files };
}
