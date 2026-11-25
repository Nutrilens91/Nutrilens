/**
 * A fake Open Food Facts response for local development and e2e tests (no network needed).
 * Deliberately awkward, like real labels: kJ only, sodium instead of salt, nested ingredients.
 */
export const OFF_FIXTURES: Record<string, unknown> = {
  "2000000000077": {
    status: 1,
    code: "2000000000077",
    product: {
      product_name: "Shrimp Flavour Noodles",
      brands: "Fixture Foods, Fixture Group",
      categories_tags: ["en:plant-based-foods", "en:pastas", "en:instant-noodles"],
      product_quantity: 70,
      product_quantity_unit: "g",
      ingredients_text: "Noodles (wheat flour, palm oil, salt), seasoning (salt, sugar, shrimp powder (shrimp, maltodextrin)), chilli",
      allergens_tags: ["en:gluten", "en:crustaceans"],
      traces_tags: ["en:milk"],
      nutriments: {
        "energy-kj_100g": 1883,
        fat_100g: 17,
        "saturated-fat_100g": 8,
        sugars_100g: 3,
        sodium_100g: 1.1,
        carbohydrates_100g: 60,
        proteins_100g: 9,
      },
    },
  },
  // Not sold in Nigeria (OFF lists other countries only): found by name search worldwide.
  "5000000000012": {
    status: 1,
    code: "5000000000012",
    product: {
      product_name: "Hazelnut Cocoa Spread",
      brands: "Fixture Foods",
      categories_tags: ["en:spreads", "en:sweet-spreads"],
      countries_tags: ["en:united-kingdom", "en:france"],
      product_quantity: 400,
      product_quantity_unit: "g",
      ingredients_text: "Sugar, palm oil, hazelnuts (13%), skimmed milk powder, fat-reduced cocoa, emulsifier (soy lecithin)",
      allergens_tags: ["en:milk", "en:nuts", "en:soybeans"],
      nutriments: {
        "energy-kcal_100g": 539,
        fat_100g: 30.9,
        "saturated-fat_100g": 10.6,
        sugars_100g: 56.3,
        salt_100g: 0.107,
        carbohydrates_100g: 57.5,
        proteins_100g: 6.3,
      },
    },
  },
};

/** The Search-a-licious stand-in: name/brand word matches over the fixtures, in OFF's reply shape. */
export function offFixtureSearch(q: string): { hits: unknown[]; count: number } {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = Object.values(OFF_FIXTURES)
    .map((r) => r as { code: string; product: Record<string, unknown> })
    .filter(({ product: p }) => {
      const text = `${p.product_name ?? ""} ${p.brands ?? ""}`.toLowerCase();
      return words.length > 0 && words.every((w) => text.includes(w));
    })
    .map(({ code, product: p }) => ({
      code,
      product_name: p.product_name,
      brands: typeof p.brands === "string" ? p.brands.split(",").map((b) => b.trim()) : [],
      countries_tags: p.countries_tags ?? [],
    }));
  return { hits, count: hits.length };
}
