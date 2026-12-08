import { hasValue, type Product } from "@nutrilens/rules";

/**
 * "Data completeness" worked out from the product as shown, field by field (fix list 2026-11-28
 * P1-5: every product said "5 of 6 fields" and listed all six, Aquarina included, which has no
 * ingredients and no nutrition panel).
 */
export interface Completeness {
  have: number;
  total: number;
  missing: string[];
}

export function completenessView(p: Pick<Product, "name" | "brand" | "packSize" | "ingredients" | "nutr" | "categoryId">): Completeness {
  const fields: [string, boolean][] = [
    ["name", p.name.trim().length > 0],
    ["brand", p.brand.trim().length > 0],
    ["pack size", typeof p.packSize === "number" && p.packSize > 0],
    ["ingredients", p.ingredients.length > 0],
    ["full nutrition panel", Object.values(p.nutr).every((v) => hasValue(v))],
    ["category", !!p.categoryId && p.categoryId !== "uncategorised"],
  ];
  return { have: fields.filter(([, ok]) => ok).length, total: fields.length, missing: fields.filter(([, ok]) => !ok).map(([n]) => n) };
}
