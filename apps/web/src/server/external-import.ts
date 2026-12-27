/**
 * Stores a product from an outside database (Open Food Facts, Foodinfo) as unverified, with a
 * live version. No "server-only" import: scripts/ops/import-foodinfo.ts uses it too.
 *
 * Unverified products are shown with their source's attribution and are never recommended as
 * better options until staff verify them (which needs a second reviewer).
 */
import { completenessOf, normalize, parseIngredients } from "@nutrilens/rules";
import { eq, schema, type Db } from "@nutrilens/db";
import { isAlcohol } from "./categorise";
import type { OffImport } from "./off-map";
import { factColumns } from "./popular-seed";
import { isRemovedBarcode } from "./removed-products";

export type ExternalSource = "off" | "foodinfo";

const PREFIX: Record<ExternalSource, string> = { off: "off", foodinfo: "fi" };

/** The label columns of a version, from an import. `categoryId` is one that exists in our tree. */
export function importVersionValues(imp: OffImport, categoryId: string) {
  const ingredients = imp.ingredientsText ? parseIngredients(imp.ingredientsText).items.map((i) => i.text) : [];
  return {
    categoryId,
    kind: imp.kind,
    name: imp.name,
    brand: imp.brand,
    packSize: imp.packSize,
    ingredientsText: imp.ingredientsText,
    mayContain: imp.mayContain,
    labelBasis: imp.basis,
    servingSize: imp.servingSize,
    label: imp.label,
    energyKcal: imp.normalised.nutr.energy_kcal,
    fatG: imp.normalised.nutr.fat_g,
    saturatesG: imp.normalised.nutr.saturates_g,
    sugarsG: imp.normalised.nutr.sugars_g,
    saltG: imp.normalised.nutr.salt_g,
    carbsG: imp.normalised.carbs_g,
    proteinG: imp.normalised.protein_g,
    fibreG: imp.normalised.fibre_g,
    extra: imp.normalised.extra as Record<string, number | null>,
    notes: imp.normalised.notes,
    problems: imp.normalised.problems,
    completeness: completenessOf({ name: imp.name, brand: imp.brand, packSize: imp.packSize, ingredients, nutr: imp.normalised.nutr, categoryId }),
  };
}

/**
 * Returns true when this call stored it; false when the barcode was already in the catalogue or
 * was removed from it (clean-up of 2026-11-26: it comes back only through Add a product), or is alcohol.
 */
export async function storeExternalProduct(db: Db, imp: OffImport, source: ExternalSource): Promise<boolean> {
  if (isAlcohol({ name: imp.name, categoryId: imp.categoryId, barcode: imp.gtin })) return false;
  if (await isRemovedBarcode(db, imp.gtin)) return false;
  const id = `${PREFIX[source]}-${imp.gtin}`;
  const [cat] = await db.select().from(schema.categories).where(eq(schema.categories.id, imp.categoryId)).limit(1);
  const categoryId = cat ? imp.categoryId : "uncategorised";
  const categoryName = cat?.name ?? "Not yet categorised";
  try {
    await db.transaction(async (tx) => {
      await tx.insert(schema.products).values({
        id,
        barcode: imp.gtin,
        status: "unverified",
        source,
        categoryId,
        searchText: normalize(`${imp.name} ${imp.brand} ${categoryName}`).slice(0, 500),
        ...factColumns(imp),
        imageUrl: imp.imageUrl ?? null,
        sourceCategory: imp.sourceCategory ?? null,
        processingGrade: imp.processingGrade ?? null,
      });
      const [v] = await tx
        .insert(schema.productVersions)
        .values({ productId: id, versionNo: 1, status: "live", needsSecondReview: false, source, sourceRef: imp.sourceRef, ...importVersionValues(imp, categoryId) })
        .returning({ id: schema.productVersions.id });
      await tx.update(schema.products).set({ currentVersionId: v!.id }).where(eq(schema.products.id, id));
    });
    return true;
  } catch {
    // Another request imported it first (unique barcode): theirs stands.
    return false;
  }
}
