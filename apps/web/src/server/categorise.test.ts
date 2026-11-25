import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assess, NO_NEEDS, recommend } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { categorise } from "./categorise";
import { mapOffProduct } from "./off-map";

/** Filing products from their names: the rules (pure), then applying them (PGlite). */

const id = (name: string, offTags?: string[]) => {
  const g = categorise({ name, offTags });
  return g ? (g.categoryId ?? `skip: ${g.reason}`) : null;
};

describe("categorise: from the name", () => {
  const cases: [string, string | null][] = [
    // Each of these was "uncategorised" in the dev catalogue.
    ["Thai Jasmine Rice", "rice"],
    ["Royal umbrella 2.5kg", "rice"],
    ["Maggi star cube", "seasoning-cubes"],
    ["Knorr chicken cubes 360g", "seasoning-cubes"],
    ["Onga", "seasoning-cubes"],
    ["Golden Morn 400g", "breakfast-cereals"],
    ["corn Flakes", "breakfast-cereals"],
    ["Quaker oats", "breakfast-cereals"],
    ["Nestle Milo", "chocolate-drinks"],
    ["Bournvita 500G", "chocolate-drinks"],
    ["3 in 1 Energy food drink", "chocolate-drinks"],
    ["chivita active", "juice-drinks"],
    ["5alive Citrix burst", "juice-drinks"],
    ["Ribena", "juice-drinks"],
    ["RC Cola Nigeria", "soft-drinks"],
    ["La Casera sabor Naranja", "soft-drinks"],
    ["Lipton peach flavor ice tea", "soft-drinks"],
    ["Lipton Yellow Label Tea", "tea-coffee"],
    ["Nescafé", "tea-coffee"],
    ["supa komando energy drink 30cl", "energy-drinks"],
    ["Vanilla Yoghurt Drink", "yoghurt-drinks"],
    ["Greek yogurt blueberry", "yoghurt"],
    ["Selský jogurt jahoda", "yoghurt"],
    ["Instant filled milk powder", "milk-powder"],
    ["Cowbell Strawberry", "milk-powder"],
    ["Lait entier stérilisé U.H.T.", "milk"],
    ["Lush chocolate milk", "milk"],
    ["Minimie Chinchin", "snacks"],
    ["Ripe plantain chips", "snacks"],
    ["Kulli kulli", "snacks"],
    ["Indomie Oriental Fried Noodles 100G", "instant-noodles"],
    ["Chicken Pepper Soup Instant Noodles", "instant-noodles"],
    ["Kari Ayam (Curry Chicken) Noodles", "instant-noodles"],
    ["Fettuccine Pasta", "pasta"],
    ["Honey Oats cookies", "biscuits"],
    ["Whole Wheat Five Grain Bread", "bread"],
    ["kings cooking margarine", "spreads"],
    ["Peanut Butter Crunchy", "spreads"],
    ["Black currant Jam", "spreads"],
    ["Banga Red Palm Oil 2ltr", "cooking-oil"],
    ["Extra Virgin Olive Oil", "cooking-oil"],
    ["Golden penny semovita 5kg", "flour"],
    ["Pounded Yam", "flour"],
    ["Yellow Maize Powder Ogi", "custard"],
    ["Custard powder mango", "custard"],
    ["Lightsoy sauce", "sauces"],
    ["Apple Cider Vinegar", "sauces"],
    ["Tomato Mix", "tomato-paste"],
    ["Sardines a la sauce citronneée", "canned-fish"],
    ["milk chocolate m&m’s", "confectionery"],
    ["Cashew Whole Nuts (Plain & Roasted)", "nuts"],
    ["Swan water 75ml", "water"],
    ["amstel malta", "malt-drinks"],
  ];
  for (const [name, want] of cases) it(`${name} → ${want}`, () => expect(id(name)).toBe(want));

  it("the specific rule wins over the general one", () => {
    expect(id("Garlic Butter Bagel Chip")).toBe("snacks"); // not bread, not spreads
    expect(id("Honey Oats cookies")).toBe("biscuits"); // not cereal
    expect(id("Choco rings")).toBe("breakfast-cereals"); // not confectionery
    expect(id("Biscuits chocolat cacao")).toBe("biscuits");
    expect(id("Pam’s Malty Hot Cocoa")).toBe("chocolate-drinks"); // "malty" isn't a malt drink
  });
});

describe("categorise: recognised, and deliberately not filed", () => {
  const cases: [string, string][] = [
    ["Zoflora Cleaner Lemon Zing", "not a food"],
    ["MAGIC HAIR GROWTH OIL", "not a food"],
    ["Joghurt Ice Cream", "ice cream"],
    ["Zalm poke bowl", "a ready meal"],
    ["Curry powder", "a spice"],
    ["Puff puff mix", "a baking mix"],
    ["Dried Mango", "dried or canned fruit"],
  ];
  for (const [name, reason] of cases) it(`${name}: ${reason}`, () => expect(id(name)).toBe(`skip: ${reason}`));

  it("alcohol, supplements and baby food are filed (and not rated); cakes and cheese are ordinary categories", () => {
    expect(id("Tinto de verano clásico con gaseosa la casera")).toBe("alcohol");
    expect(id("Baileys")).toBe("alcohol");
    expect(id("Cerelac Wheat")).toBe("baby-food");
    expect(id("Wellman original")).toBe("supplements");
    expect(id("Beef Sausage roll")).toBe("cakes-pastries");
    expect(id("Goat Cheese Slice")).toBe("cheese");
    // The name beats a loose tag for the unrated kinds: a wine drink tagged as a soda is alcohol.
    expect(categorise({ name: "Tinto de verano limón", offTags: ["en:beverages", "en:sodas"], mapped: "soft-drinks" })).toMatchObject({ categoryId: "alcohol", kind: "drink" });
  });

  it("a name that says there is no alcohol isn't alcohol", () => {
    expect(id("Pink Ouzo Mocktail")).toBe("soft-drinks");
    expect(id("Erva Mate Tee")).toBe(null); // German for tea; not the T-shirt rule
  });
  it("a tag that names one of these groups wins over a loose name", () => {
    expect(id("Hollandia Premium", ["en:beverages", "en:alcoholic-beverages", "en:beers"])).toBe("alcohol");
  });
});

describe("categorise: no guess is better than a wrong one", () => {
  it("names that say nothing are left for staff", () => {
    for (const name of ["Declan", "6156000127132", "Golden penny", "Milk", "Apple", "drink", "Exotic", "Active", "Chargement…", ""]) expect(id(name), name).toBeNull();
  });
});

describe("categorise: Open Food Facts tags", () => {
  it("a yoghurt tag gives yoghurt, unless the name says it is a drink", () => {
    expect(id("ORIGINÁL SELSKÝ", ["en:dairies", "en:yogurts"])).toBe("yoghurt");
    expect(id("Hollandia Yoghurt Drink", ["en:dairies", "en:yogurts"])).toBe("yoghurt-drinks");
    expect(id("bio bifi drink espreso", ["en:yogurts"])).toBe("yoghurt-drinks");
  });
  it("on import: the name fills in when the tags don't, and liquids are drinks", () => {
    const cola = mapOffProduct("1", { status: 1, product: { product_name: "RC Cola Nigeria", nutriments: { sugars_100g: 10.6 } } })!;
    // Before: uncategorised and "food", so 10.6 g of sugar was judged on the food thresholds.
    expect([cola.categoryId, cola.kind]).toEqual(["soft-drinks", "drink"]);
    expect(cola.normalised.notes).toContain("Category worked out from the product's name; not yet checked by NutriLens.");
    const tagged = mapOffProduct("1", { status: 1, product: { product_name: "Something", categories_tags: ["en:biscuits"] } })!;
    expect(tagged.categoryId).toBe("biscuits");
    expect(tagged.normalised.notes).toContain("Category matched from Open Food Facts tags.");
    // A wine drink tagged as a soda is no longer filed with soft drinks.
    const wine = mapOffProduct("1", { status: 1, product: { product_name: "Tinto de verano limón", categories_tags: ["en:beverages", "en:sodas"] } })!;
    expect([wine.categoryId, wine.kind]).toEqual(["alcohol", "drink"]);
    // Something that isn't food isn't imported at all.
    expect(mapOffProduct("1", { status: 1, product: { product_name: "Zoflora Cleaner Lemon Zing" } })).toBeNull();
    // A powder stays food even in a "drink" category.
    const milo = mapOffProduct("1", { status: 1, product: { product_name: "Milo", categories_tags: ["en:beverages", "en:instant-beverages"] } })!;
    expect([milo.categoryId, milo.kind]).toEqual(["chocolate-drinks", "food"]);
  });
});

describe("applying it to the catalogue", () => {
  let h: DbHandle;
  let catalogue: typeof import("./catalogue");
  let apply: typeof import("./categorise-apply");

  async function addUncategorised(gtin: string, name: string, extra: Record<string, unknown> = {}) {
    const imp = mapOffProduct(gtin, { status: 1, product: { product_name: name, brands: "Test", ...extra } })!;
    // As it was imported before the categoriser existed.
    await (await import("./external-import")).storeExternalProduct(h.db, { ...imp, categoryId: "uncategorised", kind: "food" }, "off");
    return `off-${gtin}`;
  }

  beforeAll(async () => {
    process.env.JOBS_INLINE = "0";
    h = await connect();
    await migrate(h.db);
    (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
    catalogue = await import("./catalogue");
    apply = await import("./categorise-apply");
    await catalogue.seedDemoCatalogue(h.db);
  }, 60_000);
  afterAll(async () => {
    await h.close();
  });

  it("files what the rules place, corrects food to drink, and leaves the rest", async () => {
    const noodles = await addUncategorised("6150000000017", "Chicken Pepper Soup Instant Noodles", {
      ingredients_text: "Wheat flour, palm oil, salt, sugar",
      nutriments: { "energy-kcal_100g": 470, fat_100g: 20, "saturated-fat_100g": 9, sugars_100g: 3, salt_100g: 3.1 },
    });
    const cola = await addUncategorised("6150000000024", "RC Cola Nigeria", {
      ingredients_text: "Carbonated water, sugar, colour (E150d), phosphoric acid, flavourings, caffeine",
      nutriments: { "energy-kcal_100g": 42, fat_100g: 0, "saturated-fat_100g": 0, sugars_100g: 10.6, salt_100g: 0.01 },
    });
    const wine = await addUncategorised("6150000000031", "Tinto de verano limón");
    const unknown = await addUncategorised("6150000000048", "Declan");

    const before = (await catalogue.getProduct(cola))!;
    expect([before.categoryId, before.kind, before.completeness]).toEqual(["uncategorised", "food", 4]);
    expect(recommend((await catalogue.getProduct(noodles))!, [], NO_NEEDS).empty).toBe("no_category");

    const plan = await apply.planCategories(h.db);
    expect(plan.map((p) => p.guess?.categoryId ?? null).sort()).toEqual(["alcohol", "instant-noodles", "soft-drinks", null].sort());
    expect((await apply.applyCategories(h.db, plan)).sort()).toEqual([cola, noodles, wine].sort());

    const after = (await catalogue.getProduct(cola))!;
    expect([after.categoryId, after.categoryName, after.kind, after.versionNo]).toEqual(["soft-drinks", "Soft drinks", "drink", 2]);
    expect(after.completeness).toBe(5);
    expect(after.notes).toContain(apply.CATEGORISED_NOTE);
    expect(after.ingredients).toEqual(before.ingredients);
    // 10.6 g of sugar is amber for a drink and was green-to-amber for a food: the score moves.
    expect(assess(after, NO_NEEDS).score).not.toBe(assess(before, NO_NEEDS).score);

    // The old version is kept, superseded; nothing else about the product changed.
    const versions = await h.db.select().from(schema.productVersions).where(eq(schema.productVersions.productId, cola));
    expect(versions.map((v) => v.status).sort()).toEqual(["live", "superseded"]);
    // Alcohol is filed so the app knows what it is, and it is never rated or given options.
    const filedWine = (await catalogue.getProduct(wine))!;
    expect([filedWine.categoryId, filedWine.kind]).toEqual(["alcohol", "drink"]);
    expect(assess(filedWine, NO_NEEDS)).toMatchObject({ status: "not_assessed", score: null });
    expect(recommend(filedWine, await catalogue.categoryProducts("alcohol"), NO_NEEDS).empty).toBe("not_assessed");
    expect((await catalogue.getProduct(unknown))!.categoryId).toBe("uncategorised");

    // The point of it: a scanned product that had no options now has the category's.
    const p = (await catalogue.getProduct(noodles))!;
    const rec = recommend(p, await catalogue.categoryProducts(p.categoryId), NO_NEEDS);
    expect(rec.verified.map((a) => a.product.id)).toContain("noodlesC");
    // And it can be found by its category in search.
    expect((await catalogue.searchProducts("pepper soup", "instant-noodles")).products.map((x) => x.id)).toContain(noodles);
  });

  it("is safe to run again, and never touches a verified product", async () => {
    expect(await apply.applyCategories(h.db, await apply.planCategories(h.db))).toEqual([]);
    const v = await addUncategorised("6150000000055", "Golden Morn 400g");
    await h.db.update(schema.products).set({ status: "verified" }).where(eq(schema.products.id, v));
    expect((await apply.planCategories(h.db)).map((p) => p.productId)).not.toContain(v);
    expect((await catalogue.getProduct(v))!.categoryId).toBe("uncategorised");
  });

  it("a reviewed correction wins over tags and name, on import and for products already filed", async () => {
    // Tagged "energy drinks" on Open Food Facts, named only "Yoghurt": reviewed as a yoghurt drink.
    const tags = ["en:beverages", "en:energy-drinks"];
    expect(categorise({ name: "Yoghurt", offTags: tags, mapped: "energy-drinks" })?.categoryId).toBe("energy-drinks");
    expect(categorise({ name: "Yoghurt", offTags: tags, mapped: "energy-drinks", barcode: "6151100052162" })).toMatchObject({ categoryId: "yoghurt-drinks", basis: "review", kind: "drink" });
    expect(categorise({ name: "Distinto con vino Verdejo", mapped: "soft-drinks", barcode: "8410283387224" })).toMatchObject({ categoryId: "alcohol", kind: "drink" });
    // The alcohol-free one keeps its place although its name says "tinto de verano".
    expect(categorise({ name: "Tinto de verano", barcode: "8410283312141" })?.categoryId).toBe("soft-drinks");

    const body = { status: 1, product: { product_name: "Yoghurt", brands: "Chi limited", categories_tags: tags } };
    const imp = mapOffProduct("6151100052162", body)!;
    expect([imp.categoryId, imp.kind]).toEqual(["yoghurt-drinks", "drink"]);
    expect(imp.normalised.notes.join(" ")).not.toContain("matched from Open Food Facts tags");
    // Crackers are tagged as salty snacks first; the more specific tag files them with biscuits.
    expect(mapOffProduct("6150000000079", { status: 1, product: { product_name: "Water crackers", categories_tags: ["en:snacks", "en:salty-snacks", "en:biscuits-and-crackers", "en:crackers-appetizers"] } })!.categoryId).toBe("biscuits");

    // Already in the catalogue under the wrong category.
    const store = (await import("./external-import")).storeExternalProduct;
    await store(h.db, { ...imp, categoryId: "energy-drinks" }, "off");
    await store(h.db, { ...mapOffProduct("6008155009163", { status: 1, product: { product_name: "Loya", brands: "Loya" } })!, categoryId: "milk", kind: "food" }, "off");
    // Staff verified this one: it is reported, not moved.
    await h.db.update(schema.products).set({ status: "verified" }).where(eq(schema.products.id, "off-6008155009163"));

    const plan = await apply.planCorrections(h.db);
    expect(plan.map((p) => [p.productId, p.from, p.to, !!p.blocked])).toEqual(
      expect.arrayContaining([
        ["off-6151100052162", "energy-drinks", "yoghurt-drinks", false],
        ["off-6008155009163", "milk", "milk-powder", true],
      ]),
    );
    expect(await apply.applyCorrections(h.db, plan)).toEqual(["off-6151100052162"]);
    const after = (await catalogue.getProduct("off-6151100052162"))!;
    expect([after.categoryId, after.kind, after.versionNo]).toEqual(["yoghurt-drinks", "drink", 2]);
    expect(after.notes).toContain("Category corrected by NutriLens: it is a yoghurt drink.");
    expect((await catalogue.getProduct("off-6008155009163"))!.categoryId).toBe("milk");
    // Running it again moves nothing.
    expect(await apply.applyCorrections(h.db, await apply.planCorrections(h.db))).toEqual([]);
  });

  it("a record that carries another product's name is imported under the corrected one, and says so", () => {
    const imp = mapOffProduct("6151100051219", { status: 1, product: { product_name: "Flüssiges Nahrungsergänzungsmittel", brands: "RINGANA", categories_tags: ["en:fruit-juices"] } })!;
    expect([imp.name, imp.brand, imp.categoryId]).toEqual(["Pineapple and coconut fruit drink", "Chi", "juice-drinks"]);
    expect(JSON.stringify(imp)).toContain("belonged to another product");
  });

  it("things that aren't food are taken out of the catalogue, not deleted", async () => {
    // Imported before non-food was kept out: the import refuses it now, so store it directly.
    const imp = mapOffProduct("6150000000062", { status: 1, product: { product_name: "Something", brands: "Test" } })!;
    await (await import("./external-import")).storeExternalProduct(h.db, { ...imp, name: "Dudu Osun black soap", categoryId: "uncategorised" }, "off");
    const soap = "off-6150000000062";
    const plan = await apply.planCategories(h.db);
    expect(await apply.removeNonFood(h.db, plan)).toEqual([soap]);
    expect(await catalogue.getProduct(soap)).toBeNull();
    const [row] = await h.db.select().from(schema.products).where(eq(schema.products.id, soap));
    expect(row?.status).toBe("rejected");
    expect(await apply.removeNonFood(h.db, await apply.planCategories(h.db))).toEqual([]);
  });

  it("the two new categories exist", async () => {
    const cats = (await catalogue.listCategories()).map((c) => `${c.id}:${c.kind}`);
    expect(cats).toEqual(expect.arrayContaining(["yoghurt:food", "nuts:food", "cakes-pastries:food", "cheese:food", "alcohol:drink", "supplements:food", "baby-food:food"]));
  });
});
