/**
 * Copies named products, each with its current version, from one database to another: the
 * working-set products the live catalogue doesn't hold (2026-12-29). copy-catalogue.ts copies
 * everything; this copies only what a list names and the target lacks.
 *
 *   SOURCE_DATABASE_URL=<local> TARGET_DATABASE_URL=<live> npx tsx scripts/ops/copy-products.ts --file <list.json> [--apply]
 *
 * The list is the keep-only file ({ keep: [{ id, name }] }). For each id the target has no
 * product row for:
 * - the same barcode under another id on the target: nothing is copied, and the pair is printed
 *   (it is the same product from another source; the caller keeps that one instead);
 * - otherwise the product row and its current version are written as they are in the source,
 *   without the links to people and versions the target doesn't have, and the barcode is taken
 *   off the target's removed list.
 * Products the target already has are left exactly as they are. One transaction.
 */
import { readFileSync } from "node:fs";
import { connect, sql } from "@nutrilens/db";

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (Array.isArray(r) ? (r as Row[]) : ((r as { rows: Row[] }).rows ?? []));
const asRow = (x: unknown): Row => (typeof x === "string" ? JSON.parse(x) : (x as Row));

async function main(): Promise<number> {
  const at = process.argv.indexOf("--file");
  const file = at > 0 ? process.argv[at + 1] : undefined;
  const src = process.env.SOURCE_DATABASE_URL;
  const dst = process.env.TARGET_DATABASE_URL;
  if (!file || !src || !dst || src === dst) {
    console.error("Set SOURCE_DATABASE_URL and TARGET_DATABASE_URL (different databases) and pass --file <list.json>.");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const keep = (JSON.parse(readFileSync(file, "utf8")) as { keep: { id: string; name: string }[] }).keep;
  const source = await connect({ url: src });
  const target = await connect({ url: dst });
  try {
    const there = rowsOf(await target.db.execute(sql`select id, barcode from products`));
    const ids = new Set(there.map((p) => String(p.id)));
    const byBarcode = new Map(there.filter((p) => p.barcode).map((p) => [String(p.barcode), String(p.id)]));
    const categories = new Set(rowsOf(await target.db.execute(sql`select id from categories`)).map((c) => String(c.id)));

    const copy: { product: Row; version: Row }[] = [];
    const same: [string, string][] = [];
    for (const k of keep.filter((x) => !ids.has(x.id))) {
      const [got] = rowsOf(
        await source.db.execute(sql`select to_jsonb(p) as p, to_jsonb(v) as v from products p join product_versions v on v.id = p.current_version_id where p.id = ${k.id} and p.status in ('verified', 'unverified') and p.merged_into_id is null`),
      );
      if (!got) {
        console.log(`! ${k.id} | ${k.name}: not live in the source either`);
        continue;
      }
      const product = asRow(got.p);
      const version = asRow(got.v);
      const twin = product.barcode ? byBarcode.get(String(product.barcode)) : undefined;
      if (twin) {
        same.push([k.id, twin]);
        console.log(`= ${k.id} is ${twin} on the target (same barcode) | ${k.name}`);
        continue;
      }
      if (!categories.has(String(version.category_id))) {
        console.log(`! ${k.id} | ${k.name}: the target has no category ${String(version.category_id)}`);
        continue;
      }
      // People and earlier versions belong to the source database.
      copy.push({ product: { ...product, merged_into_id: null }, version: { ...version, base_version_id: null, created_by: null, approved_by: null } });
      console.log(`+ ${k.id} | ${String(version.brand)} | ${k.name}`);
    }
    console.log(`\n${apply ? "Copying" : "Dry run"}: ${copy.length} products to copy, ${same.length} already there under another id, ${keep.length - copy.length - same.length} of the list untouched.`);
    console.log(`SAME ${JSON.stringify(Object.fromEntries(same))}`);
    if (!apply || !copy.length) return 0;

    await target.db.transaction(async (tx) => {
      // products.current_version_id is checked at commit (deferred), after the versions are in.
      await tx.execute(sql`INSERT INTO products SELECT * FROM jsonb_populate_recordset(null::products, ${JSON.stringify(copy.map((c) => c.product))}::jsonb) ON CONFLICT DO NOTHING`);
      await tx.execute(sql`INSERT INTO product_versions SELECT * FROM jsonb_populate_recordset(null::product_versions, ${JSON.stringify(copy.map((c) => c.version))}::jsonb) ON CONFLICT DO NOTHING`);
      const orphans = rowsOf(await tx.execute(sql`select count(*)::int as n from products t where t.current_version_id is not null and not exists (select 1 from product_versions v where v.id = t.current_version_id)`));
      if (Number(orphans[0]?.n)) throw new Error("A product would point at a version that was not copied; nothing written.");
      const barcodes = copy.map((c) => c.product.barcode).filter((b): b is string => typeof b === "string" && !!b);
      const wanted = copy.map((c) => String(c.product.id));
      await tx.execute(sql`DELETE FROM removed_products WHERE product_id = ANY(${sql.raw(`ARRAY[${wanted.map((w) => `'${w.replace(/'/g, "''")}'`).join(",")}]::text[]`)})`);
      if (barcodes.length) await tx.execute(sql`DELETE FROM removed_products WHERE barcode = ANY(${sql.raw(`ARRAY[${barcodes.map((w) => `'${w.replace(/'/g, "''")}'`).join(",")}]::text[]`)})`);
      await tx.execute(sql`INSERT INTO audit_log (actor_id, action, target, metadata) VALUES (NULL, 'catalogue.products_copied', 'catalogue', ${JSON.stringify({ copied: copy.length, ids: wanted.slice(0, 80) })}::jsonb)`);
    });
    console.log(`Copied ${copy.length} products.`);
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
