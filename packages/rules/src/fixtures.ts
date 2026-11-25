import type { Product } from "./types";

/** Demo products from the prototype. Not real products; prices and partners live elsewhere. */
export const DEMO_PRODUCTS: readonly Product[] = [
  {
    id: "noodles", name: "Chicken Instant Noodles", brand: "Demo Foods", categoryId: "instant-noodles",
    categoryName: "Instant noodles", kind: "food", packSize: 70, verified: true, completeness: 6, mayContain: "",
    ingredients: ["Wheat flour", "Palm oil", "Salt", "Sugar", "Crayfish powder", "Onion", "Spices"],
    nutr: { sugars_g: 3, fat_g: 18, saturates_g: 8, salt_g: 2.8, energy_kcal: 460 },
  },
  {
    id: "noodlesB", name: "Low-Salt Chicken Noodles", brand: "Demo Foods", categoryId: "instant-noodles",
    categoryName: "Instant noodles", kind: "food", packSize: 70, verified: true, completeness: 6,
    mayContain: "May contain crustaceans",
    ingredients: ["Wheat flour", "Palm oil", "Salt", "Onion", "Garlic", "Spices"],
    nutr: { sugars_g: 2, fat_g: 15, saturates_g: 4, salt_g: 0.9, energy_kcal: 430 },
  },
  {
    id: "noodlesC", name: "Wholewheat Veg Noodles", brand: "Demo Grains", categoryId: "instant-noodles",
    categoryName: "Instant noodles", kind: "food", packSize: 80, verified: true, completeness: 6, mayContain: "",
    ingredients: ["Wholewheat flour", "Sunflower oil", "Carrot", "Onion", "Salt", "Spices"],
    nutr: { sugars_g: 2.5, fat_g: 5, saturates_g: 1.2, salt_g: 0.28, energy_kcal: 360 },
  },
  {
    id: "malt", name: "Classic Malt Drink", brand: "Demo Drinks", categoryId: "malt-drinks",
    categoryName: "Malt drink", kind: "drink", packSize: 330, verified: true, completeness: 6, mayContain: "",
    ingredients: ["Water", "Malted barley", "Sugar", "Milk solids", "Caramel colour", "Vitamins"],
    nutr: { sugars_g: 12, fat_g: 0.5, saturates_g: 0.3, salt_g: 0.05, energy_kcal: 62 },
  },
  {
    id: "maltB", name: "Malt Drink, Less Sugar", brand: "Demo Drinks", categoryId: "malt-drinks",
    categoryName: "Malt drink", kind: "drink", packSize: 330, verified: true, completeness: 6, mayContain: "",
    ingredients: ["Water", "Malted barley", "Sugar", "Caramel colour", "Vitamins"],
    nutr: { sugars_g: 4.5, fat_g: 0, saturates_g: 0, salt_g: 0.04, energy_kcal: 30 },
  },
  {
    id: "maltC", name: "Zero Sugar Malt", brand: "Demo Drinks", categoryId: "malt-drinks",
    categoryName: "Malt drink", kind: "drink", packSize: 330, verified: false, completeness: 5, mayContain: "",
    ingredients: ["Water", "Malted barley", "Sweetener", "Caramel colour"],
    // 0.5 g, not 1.5 g: "zero sugar" allows at most 0.5 g per 100 ml (rules 2026.11.25 plausibility).
    nutr: { sugars_g: 0.5, fat_g: 0, saturates_g: 0, salt_g: null, energy_kcal: 12 },
  },
];

export function demoProduct(id: string): Product | undefined {
  return DEMO_PRODUCTS.find((p) => p.id === id);
}
