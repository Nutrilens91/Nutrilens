import "server-only";
import { and, eq, gte, inArray, schema, sql, withSystem } from "@nutrilens/db";
import { getDb } from "./db";
import type { FeatureLookups } from "./rec-features";

/**
 * What the feature builder looks up in the database (docs/recommender.md). Catalogue-level
 * numbers only: nothing here is about the person asking.
 */

/** A product's save count is used only from this many people up, so one person's save is never a signal. */
export const MIN_SAVES_COUNTED = 3;
const SAVES_TTL_MS = 10 * 60_000;
const MODELS_TTL_MS = 60_000;

const g = globalThis as unknown as {
  __nlRecSaves?: { at: number; counts: Map<string, number> };
  __nlRecModels?: { at: number; versions: LiveModels };
};

/**
 * How many people saved each product. saved_products is a personal table, so this is the one
 * place it is read across people: as a count per product, refreshed every ten minutes, with
 * counts under MIN_SAVES_COUNTED left out.
 */
async function saveCounts(): Promise<Map<string, number>> {
  const now = Date.now();
  if (g.__nlRecSaves && now - g.__nlRecSaves.at < SAVES_TTL_MS) return g.__nlRecSaves.counts;
  const db = await getDb();
  const rows = await withSystem(db, (tx) =>
    tx
      .select({ id: schema.savedProducts.productId, n: sql<number>`count(*)::int` })
      .from(schema.savedProducts)
      .groupBy(schema.savedProducts.productId)
      .having(sql`count(*) >= ${MIN_SAVES_COUNTED}`),
  );
  const counts = new Map(rows.map((r) => [r.id, Number(r.n)]));
  g.__nlRecSaves = { at: now, counts };
  return counts;
}

/** Similarity, 30-day lookups and saves for the candidates of one scanned product. */
export async function featureLookups(scannedId: string, candidateIds: readonly string[]): Promise<FeatureLookups> {
  if (!candidateIds.length) return { similarity: new Map(), demand: new Map(), saves: new Map() };
  const db = await getDb();
  const ids = [...new Set(candidateIds)];
  const from = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
  const [near, demand, saves] = await Promise.all([
    db
      .select({ id: schema.productNeighbours.neighbourId, similarity: schema.productNeighbours.similarity })
      .from(schema.productNeighbours)
      .where(and(eq(schema.productNeighbours.productId, scannedId), inArray(schema.productNeighbours.neighbourId, ids))),
    db
      .select({ id: schema.productDemand.productId, n: sql<number>`sum(${schema.productDemand.count})::int` })
      .from(schema.productDemand)
      .where(and(inArray(schema.productDemand.productId, ids), gte(schema.productDemand.day, from)))
      .groupBy(schema.productDemand.productId),
    saveCounts(),
  ]);
  return {
    similarity: new Map(near.map((r) => [r.id, r.similarity])),
    demand: new Map(demand.map((r) => [r.id, Number(r.n)])),
    saves,
  };
}

export interface LiveModels {
  ranker: string | null;
  substitutes: string | null;
}

/** The live model versions (rec_models), for the result cache key. Cached for a minute. */
export async function liveModels(): Promise<LiveModels> {
  const now = Date.now();
  if (g.__nlRecModels && now - g.__nlRecModels.at < MODELS_TTL_MS) return g.__nlRecModels.versions;
  const versions: LiveModels = { ranker: null, substitutes: null };
  try {
    const db = await getDb();
    const rows = await db.select({ version: schema.recModels.version, kind: schema.recModels.kind }).from(schema.recModels).where(eq(schema.recModels.status, "live"));
    for (const r of rows) if (r.kind === "ranker" || r.kind === "substitutes") versions[r.kind] = r.version;
  } catch {
    /* the registry is only part of a cache key: without it the key just doesn't change with the model */
  }
  g.__nlRecModels = { at: now, versions };
  return versions;
}

/** Tests only. */
export function resetRecLookupCaches(): void {
  g.__nlRecSaves = undefined;
  g.__nlRecModels = undefined;
}
