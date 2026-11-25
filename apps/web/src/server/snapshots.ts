import "server-only";
import type { ResultSnapshot } from "@/lib/catalogue-types";
import { config } from "./config";
import { decrypt, encrypt } from "./crypto";

/** Scan result snapshots are encrypted at rest, bound to the owner's id (F15). */

export const scanAad = (userId: string) => `scan:${userId}`;

export function sealSnapshot(userId: string, snap: ResultSnapshot): string {
  return encrypt(JSON.stringify(snap), config.dataKey, scanAad(userId));
}

export function openSnapshot(userId: string, enc: string | null): ResultSnapshot | null {
  if (!enc) return null;
  try {
    const snap = JSON.parse(decrypt(enc, config.dataKey, scanAad(userId))) as ResultSnapshot;
    return snap.v === 1 ? snap : null;
  } catch {
    return null;
  }
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const PRODUCT_ID_RE = /^[a-zA-Z0-9-]{2,80}$/;
