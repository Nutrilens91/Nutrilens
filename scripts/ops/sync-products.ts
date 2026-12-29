/**
 * Brings named products in one database in line with the same products in another: the working
 * set on the live site with the local records the owner reviewed (2026-12-29). Earlier local
 * corrections had never reached live, so some live records differed from the reviewed ones.
 *
 *   SOURCE_DATABASE_URL=<local> TARGET_DATABASE_URL=<live> npx tsx scripts/ops/sync-products.ts --file <list.json> [--map a=b,c=d] [--apply]
 *
 * The list is the keep-only file. `--map source-id=target-id` names a product that has another id
 * on the target. For each product whose label data differs, the target gets a new version with
 * the source's name, brand, category, kind, pack size, ingredients, label and notes. A value the
 * source lacks and the target has is kept (same label basis only), so nothing is lost.
 * Pack-checked, pending, archived and merged products on the target are never touched.
 */
import { readFileSync } from "node:fs";
import { connect, eq, schema } from "@nutrilens/db";
import { normalize } from "@nutrilens/rules";

const PANEL = ["energyKcal", "fatG", "saturatesG", "sugarsG", "saltG", "carbsG", "proteinG", "fibreG"] as const;
const SAME = ["name", "brand", "categoryId", "kind", "packSize", "ingredientsText", "mayContain", "labelBasis", "servingSize", "reviewNote", ...PANEL] as const;
const eqv = (a: unknown, b: unknown) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 0.0051 : (a ?? null) === (b ?? null));

async function main(): Promise<number> {
  const arg = (n: string) => {
    const i = process.argv.indexOf(n);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const file = arg("--file");
  const src = process.env.SOURCE_DATABASE_URL;
  const dst = process.env.TARGET_DATABASE_URL;
  if (!file || !src || !dst || src === dst) {
    console.error("Set SOURCE_DATABASE_URL and TARGET_DATABASE_URL (different databases) and pass --file <list.json>.");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const map = new Map((arg("--map") ?? "").split(",").filter(Boolean).map((p) => p.split("=") as [string, string]));
  const keep = (JSON.parse(readFileSync(file, "utf8")) as { keep: { id: string; name: string }[] }).keep;
  const source = await connect({ url: src });
  const target = await connect({ url: dst });
  const count = { changed: 0, same: 0, skipped: 0 };
  try {
    const categories = new Map((await target.db.select().from(schema.categories)).map((c) => [c.id, c.name]));
    for (const k of keep) {
      const [sp] = await source.db.select().from(schema.products).where(eq(schema.products.id, k.id)).limit(1);
      const [sv] = sp?.currentVersionId ? await source.db.select().from(schema.productVersions).where(eq(schema.productVersions.id, sp.currentVersionId)).limit(1) : [];
      const tid = map.get(k.id) ?? k.id;
      const [tp] = await target.db.select().from(schema.products).where(eq(schema.products.id, tid)).limit(1);
      const [tv] = tp?.currentVersionId ? await target.db.select().from(schema.productVersions).where(eq(schema.productVersions.id, tp.currentVersionId)).limit(1) : [];
      if (!sp || !sv || !tp || !tv || tp.mergedIntoId || tp.status !== "unverified" || !categories.has(sv.categoryId)) {
        count.skipped++;
        console.log(`! ${tid} | ${k.name}: ${!sp || !sv ? "not in the source" : !tp || !tv ? "not in the target" : tp.mergedIntoId ? "merged" : tp.status !== "unverified" ? tp.status : "category missing"}`);
        continue;
      }
      // What the new version would hold: the source's record, keeping a value only the target has.
      const sameBasis = sv.labelBasis === tv.labelBasis;
      const panel = Object.fromEntries(PANEL.map((c) => [c, sv[c] ?? (sameBasis ? tv[c] : null)])) as Record<(typeof PANEL)[number], number | null>;
      const next = {
        name: sv.name, brand: sv.brand, categoryId: sv.categoryId, kind: sv.kind, packSize: sv.packSize ?? tv.packSize,
        ingredientsText: sv.ingredientsText.trim() ? sv.ingredientsText : tv.ingredientsText,
        mayContain: sv.mayContain.trim() ? sv.mayContain : tv.mayContain,
        labelBasis: sv.labelBasis, servingSize: sv.servingSize ?? (sameBasis ? tv.servingSize : null),
        reviewNote: sv.ingredientsText.trim() ? sv.reviewNote : tv.reviewNote,
        ...panel,
      };
      const changed = SAME.filter((f) => !eqv(next[f], tv[f]));
      if (!changed.length) {
        count.same++;
        continue;
      }
      count.changed++;
      console.log(`~ ${tid} | ${sv.brand} | ${sv.name} | ${changed.join(", ")}`);
      if (!apply) continue;
      const { id: _id, versionNo, createdAt: _c, ...rest } = tv;
      void _id;
      void _c;
      await target.db.transaction(async (tx) => {
        const all = await tx.select({ n: schema.productVersions.versionNo }).from(schema.productVersions).where(eq(schema.productVersions.productId, tp.id));
        const [nv] = await tx
          .insert(schema.productVersions)
          .values({
            ...rest, ...next,
            label: sameBasis ? { ...tv.label, ...sv.label } : sv.label,
            extra: sameBasis ? { ...(tv.extra ?? {}), ...(sv.extra ?? {}) } : (sv.extra ?? {}),
            notes: sv.notes, problems: sv.problems, completeness: sv.completeness,
            versionNo: Math.max(versionNo, ...all.map((r) => r.n)) + 1,
            baseVersionId: tv.id, status: "live", needsSecondReview: false,
            source: tv.source === "foodinfo" ? "import" : tv.source,
          })
          .returning({ id: schema.productVersions.id });
        await tx.update(schema.productVersions).set({ status: "superseded" }).where(eq(schema.productVersions.id, tv.id));
        await tx
          .update(schema.products)
          .set({ currentVersionId: nv!.id, categoryId: next.categoryId, updatedAt: new Date(), searchText: normalize(`${next.name} ${next.brand} ${categories.get(next.categoryId) ?? ""}`).slice(0, 500) })
          .where(eq(schema.products.id, tp.id));
        await tx.insert(schema.auditLog).values({ action: "catalogue.synced_from_reviewed", actorId: null, target: `product:${tp.id}`, metadata: { fields: changed } });
      });
    }
    console.log(`\n${apply ? "Done" : "Dry run"}: ${count.changed} records brought in line, ${count.same} already the same, ${count.skipped} skipped.`);
    return 0;
  } finally {
    await source.close();
    await target.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
