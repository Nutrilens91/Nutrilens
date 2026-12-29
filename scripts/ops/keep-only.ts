/**
 * Cuts the catalogue down to a given list: every live product whose id is not in the list is
 * archived (owner's working set of 2026-12-29). Archiving is the catalogue removal of
 * removed-products.ts: status "rejected", a row in removed_products, nothing deleted. Undo on
 * Admin, Removed products.
 *
 * The file is JSON: { keep: [{ id, name }], remove: [{ id, name }] }. Both lists are checked
 * against the database before anything changes: together they must be exactly the live
 * catalogue, so a product added since the list was made stops the run instead of being archived
 * unseen.
 *
 *   DATABASE_URL=<db> npx tsx scripts/ops/keep-only.ts --file data/library-working-set-2026-12-29.json            (dry run)
 *   DATABASE_URL=<db> npx tsx scripts/ops/keep-only.ts --file data/library-working-set-2026-12-29.json --apply
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { connect, sql } from "@nutrilens/db";
import { applyRemoval } from "../../apps/web/src/server/removed-products";

type Item = { id: string; name: string };

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  const dataDir = process.env.DATABASE_DIR;
  const at = process.argv.indexOf("--file");
  const file = at > 0 ? process.argv[at + 1] : undefined;
  if ((!url && !dataDir) || !file) {
    console.error("Set DATABASE_URL (or DATABASE_DIR) and pass --file <list.json>.");
    return 2;
  }
  const apply = process.argv.includes("--apply");
  const list = JSON.parse(readFileSync(file, "utf8")) as { keep: Item[]; remove: Item[] };
  const keep = new Set(list.keep.map((x) => x.id));
  const remove = new Set(list.remove.map((x) => x.id));

  const h = await connect({ url, dataDir });
  try {
    const rowsOf = (r: unknown): Record<string, unknown>[] => (Array.isArray(r) ? r : ((r as { rows: Record<string, unknown>[] }).rows ?? []));
    const live = async () =>
      rowsOf(
        await h.db.execute(sql`
          select p.id, v.name from products p left join product_versions v on v.id = p.current_version_id
          where p.status in ('verified', 'unverified') and p.merged_into_id is null and p.is_demo = false
        `),
      ).map((r) => ({ id: String(r.id), name: String(r.name ?? "") }));

    const now = await live();
    const ids = new Set(now.map((p) => p.id));
    const unlisted = now.filter((p) => !keep.has(p.id) && !remove.has(p.id));
    const gone = [...keep, ...remove].filter((id) => !ids.has(id));
    const both = [...keep].filter((id) => remove.has(id));
    console.log(`Live products: ${now.length}. In the list: keep ${keep.size}, archive ${remove.size}.`);
    // --archive-unlisted: for a catalogue that isn't the one the list was made from (the live
    // site's): whatever is live and not in the keep list is archived, and keep-list products
    // this catalogue doesn't hold are named, not guessed at.
    const loose = process.argv.includes("--archive-unlisted");
    if (loose) {
      const missing = list.keep.filter((x) => !ids.has(x.id));
      const out = now.filter((p) => !keep.has(p.id));
      console.log(`Kept: ${now.length - out.length}. To archive: ${out.length} (${unlisted.length} of them not in the list at all). Keep-list products not live here: ${missing.length}.`);
      for (const m of missing) console.log(`  missing: ${m.id} | ${m.name}`);
      for (const p of unlisted.slice(0, 400)) console.log(`  unlisted, to archive: ${p.id} | ${p.name}`);
      if (!apply) {
        console.log("Dry run. --apply archives them.");
        return 0;
      }
      const n = await applyRemoval(h.db, out.map((p) => p.id), basename(file), { reason: "not_in_working_set" });
      console.log(`Archived ${n} products. Live now: ${(await live()).length}.`);
      return 0;
    }
    if (unlisted.length || gone.length || both.length) {
      if (unlisted.length) console.error(`Live but in neither list (${unlisted.length}): ${unlisted.slice(0, 10).map((p) => p.name).join("; ")}`);
      if (gone.length) console.error(`In the list but not live (${gone.length}): ${gone.slice(0, 10).join(", ")}`);
      if (both.length) console.error(`In both lists (${both.length}).`);
      console.error("The list and the catalogue don't match. Nothing was changed.");
      return 1;
    }
    if (!apply) {
      console.log("Dry run: the list matches the catalogue. --apply archives the second group.");
      return 0;
    }
    const n = await applyRemoval(h.db, [...remove], basename(file), { reason: "not_in_working_set" });
    console.log(`Archived ${n} products. Live now: ${(await live()).length}. Restart the app: it caches products in memory.`);
    return 0;
  } finally {
    await h.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
