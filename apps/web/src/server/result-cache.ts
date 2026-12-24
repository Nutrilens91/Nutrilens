/**
 * Result cache keys (loophole H16). Pure, unit-tested.
 *
 * A personal result depends on three things, so the key has all three:
 *   product version id · rules version · profile hash
 * Change any of them (a reformulation, a new lexicon, a new allergy) and the key changes,
 * so a stale result can never be served.
 *
 * The profile hash is an HMAC with a server secret: health needs come from a small set of
 * options, so a plain hash could be reversed by trying them all.
 */
import { createHmac } from "node:crypto";
import type { HealthNeeds } from "@nutrilens/rules";

export function canonicalNeeds(n: HealthNeeds): string {
  return JSON.stringify({
    c: [...n.conditions].sort(),
    s: [...n.sensitivities].sort(),
    a: [...new Set((n.customAvoid ?? []).map((w) => w.trim().toLowerCase()).filter(Boolean))].sort(),
    // Age, size, goal and activity change the daily limits. Left out when not given, so the
    // hash of a profile saved before they existed stays what it was.
    ...(n.about && Object.keys(n.about).length ? { b: Object.fromEntries(Object.entries(n.about).sort(([x], [y]) => (x < y ? -1 : 1))) } : {}),
  });
}

export function profileHash(secret: string, userId: string, needs: HealthNeeds): string {
  return createHmac("sha256", secret).update(`needs|${userId}|${canonicalNeeds(needs)}`).digest("base64url").slice(0, 22);
}

export function resultKey(versionId: string, rulesVersion: string, hash: string): string {
  return `${versionId}|${rulesVersion}|${hash}`;
}

/** Small in-process LRU. Results are cheap to recompute; this only saves repeat work. */
export class Lru<V> {
  private map = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  get size() {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
}
