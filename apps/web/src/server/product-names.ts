import "server-only";
import { desc, inArray, schema } from "@nutrilens/db";
import { displayBrand, displayName } from "@/lib/catalogue-quality";
import { decodeEntities } from "@/lib/admin-text";
import { getDb } from "./db";

/**
 * Names for product ids (admin audit 2026-11-28, item 4): the review queue, report pages and
 * My submissions show "Coco Pops (Kellogg's)" instead of "off-6154000283001". Catalogue data
 * only, nothing personal. The live version's name, else the newest version's (a product that is
 * pending or was taken out). Ids with no product are left out: callers show the id instead.
 */
export async function productNames(ids: readonly string[]): Promise<Map<string, { name: string; brand: string }>> {
  const clean = [...new Set(ids.filter((id) => /^[a-zA-Z0-9-]{2,80}$/.test(id)))].slice(0, 500);
  const out = new Map<string, { name: string; brand: string }>();
  if (!clean.length) return out;
  const db = await getDb();
  const [products, versions] = await Promise.all([
    db.select({ id: schema.products.id, current: schema.products.currentVersionId }).from(schema.products).where(inArray(schema.products.id, clean)),
    db
      .select({ id: schema.productVersions.id, productId: schema.productVersions.productId, name: schema.productVersions.name, brand: schema.productVersions.brand })
      .from(schema.productVersions)
      .where(inArray(schema.productVersions.productId, clean))
      .orderBy(desc(schema.productVersions.versionNo)),
  ]);
  for (const p of products) {
    const mine = versions.filter((v) => v.productId === p.id);
    const v = mine.find((x) => x.id === p.current) ?? mine[0];
    if (!v) continue;
    const brand = decodeEntities(v.brand);
    out.set(p.id, { name: displayName(decodeEntities(v.name), brand), brand: displayBrand(brand) });
  }
  return out;
}
