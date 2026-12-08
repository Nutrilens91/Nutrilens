import { describe, expect, it } from "vitest";
import {
  assess,
  avoidConcepts,
  avoidWordMeanings,
  checkConcept,
  concept,
  conceptsIn,
  CONCEPT_GROUPS,
  DEFAULT_RULES,
  findTerms,
  ingredientConflicts,
  LEXICONS,
  matchLabel,
  matchNodes,
  matchText,
  recommend,
  SIGNAL_LEXICONS,
  VOCABULARY,
  type HealthNeeds,
  type Product,
  type WordLists,
} from "../src";

/**
 * The shared vocabulary (rules 2026.11.9 and 2026.11.10): a person's own avoid word and a
 * product's label text are both read into concepts. Each "was Good match" case is an input that
 * passed before.
 */

const product = (ingredients: string[], o: Partial<Product> = {}): Product => ({
  id: "p",
  name: "Test product",
  brand: "Test",
  categoryId: "test",
  categoryName: "Test",
  kind: "food",
  packSize: 100,
  verified: true,
  completeness: 6,
  ingredients,
  mayContain: "",
  nutr: { energy_kcal: 100, fat_g: 1, saturates_g: 0.5, sugars_g: 1, salt_g: 0.1 },
  ...o,
});
const avoid = (...customAvoid: string[]): HealthNeeds => ({ conditions: [], sensitivities: [], customAvoid });
const label = (words: string[], ingredients: string[], o: Partial<Product> = {}) => matchLabel(assess(product(ingredients, o), avoid(...words)));
const lists: WordLists = (l) => (l.kind === "sensitivity" ? LEXICONS[l.id] : SIGNAL_LEXICONS[l.id]);
const ids = (word: string) => avoidConcepts(word).map((c) => c.id);

describe("the same thing under another name (was Good match)", () => {
  const cases: [string, string[]][] = [
    // 2026.11.9: names of lists that were already reviewed.
    ["groundnut", ["Roasted peanuts", "Salt"]],
    ["ground nuts", ["Peanut paste"]],
    ["Ground-nut", ["Arachis oil"]],
    ["peanut", ["Groundnut oil", "Salt"]],
    ["gyada", ["Peanuts"]],
    ["shellfish", ["Prawn powder", "Salt"]],
    ["shellfish", ["Oyster sauce"]],
    ["seafood", ["Crayfish", "Salt"]],
    ["seafood", ["Tuna"]],
    ["dairy", ["Skimmed milk powder", "Sugar"]],
    ["dairy", ["Whey", "Casein"]],
    ["egg", ["Albumen"]],
    ["eggs", ["Mayonnaise"]],
    ["corn", ["Maize starch"]],
    ["maize", ["Cornflour"]],
    ["soya", ["Tofu"]],
    ["msg", ["Flavour enhancer (E621)"]],
    ["nuts", ["Cashew", "Almond paste"]],
    ["nuts", ["Groundnut"]],
    ["gluten", ["Barley malt extract"]],
    ["sugar", ["Sucrose", "Glucose syrup"]],
    ["alcohol", ["Ethanol"]],
    ["sweeteners", ["Sucralose"]],
    ["beniseed", ["Tahini"]],
    // 2026.11.10: meat and its kinds, palm oil, single grains and nuts.
    ["pork", ["Gelatine", "Lard", "Bacon bits"]],
    ["pork", ["Ham", "Water"]],
    ["pork", ["Porcine gelatine"]],
    ["pig", ["Pancetta"]],
    ["beef", ["Bovine gelatine", "Tallow"]],
    ["beef", ["Veal stock"]],
    ["beef", ["Flavouring (beef)"]],
    ["meat", ["Chicken fat", "Salt"]],
    ["meat", ["Lard"]],
    ["meat", ["Gelatine"]],
    ["meat", ["Emulsifier (E471), stabiliser (E441)"]],
    ["meat", ["Mutton"]],
    ["poultry", ["Mechanically separated turkey"]],
    ["goat", ["Goat meat", "Pepper"]],
    ["wheat", ["Semolina", "Durum flour"]],
    ["wheat", ["Wholewheat flour"]],
    ["wheat", ["Couscous"]],
    ["barley", ["Malt extract"]],
    ["palm oil", ["Vegetable oil (palm olein)"]],
    ["palm oil", ["Vegetable Fat (Palm)"]],
    ["palm oil", ["Palm kernel oil"]],
    ["Palm-oil", ["Palmolein"]],
    ["cashew nuts", ["Cashews", "Salt"]],
    ["hazelnut", ["Gianduja"]],
    ["almond", ["Marzipan"]],
  ];
  for (const [word, ingredients] of cases)
    it(`"${word}" against ${ingredients.join(", ")}`, () => {
      expect(label([word], ingredients)).toBe("Not suitable");
    });

  it("says what was found and how the word was read", () => {
    const a = assess(product(["Roasted peanuts", "Salt"]), avoid("groundnut"));
    expect(a.score).toBeNull();
    expect(a.evidence[0]).toEqual({ code: "custom_avoid", text: `Your health profile says you avoid "groundnut" (checked as peanut). This product contains peanut, so it isn't suitable for you.` });
    expect(a.hits).toContain("peanut");
    expect(assess(product(["Wheat flour", "Lard"]), avoid("pork")).evidence[0]?.text).toBe(`Your health profile says you avoid "pork" (checked as pork). This product contains lard, so it isn't suitable for you.`);
  });
  it("the word itself on the label is still reported once, the old way", () => {
    const a = assess(product(["Egg", "Flour"]), avoid("egg"));
    expect(a.evidence.filter((e) => e.code === "custom_avoid").map((e) => e.text)).toEqual(["Your health profile says you avoid egg. This product contains it, so it isn't suitable for you."]);
  });
  it("highlights the ingredient", () => {
    expect(ingredientConflicts("Skimmed milk powder", avoid("dairy"))).toBe(true);
    expect(ingredientConflicts("Lard", avoid("pork"))).toBe(true);
    expect(ingredientConflicts("Gelatine", avoid("pork"))).toBe(true);
    expect(ingredientConflicts("Rice", avoid("dairy", "pork"))).toBe(false);
  });
});

describe("levels: a member, its group, and the members beside it", () => {
  it("avoiding the group finds every member", () => {
    for (const ingredients of [["Lard"], ["Beef extract"], ["Chicken"], ["Lamb"], ["Sausage"], ["Kilishi"]]) expect(label(["meat"], ingredients)).toBe("Not suitable");
  });
  it("avoiding one member doesn't find the ones beside it", () => {
    expect(label(["pork"], ["Beef", "Chicken", "Tallow", "Mutton"])).toBe("Good match");
    expect(label(["beef"], ["Pork", "Lard", "Bacon", "Chicken"])).toBe("Good match");
    expect(label(["cashew"], ["Almonds", "Hazelnut paste"])).toBe("Good match");
    expect(label(["wheat"], ["Barley", "Rye flakes", "Oat fibre"])).not.toBe("Not suitable");
    expect(label(["barley"], ["Wheat flour", "Semolina"])).not.toBe("Not suitable");
  });
  it("a word that doesn't say which member is a possible source: Caution", () => {
    const pork = assess(product(["Sugar", "Gelatine"]), avoid("pork"));
    expect(matchLabel(pork)).toBe("Caution");
    expect(pork.evidence[0]).toEqual({
      code: "possible",
      text: 'Your health profile says you avoid "pork". This product contains gelatine, which is sometimes pork: check the pack or ask the maker.',
    });
    expect(label(["pork"], ["Sausage"])).toBe("Caution");
    expect(label(["beef"], ["Stock", "Salt"])).toBe("Caution");
    expect(label(["cashew"], ["Mixed nuts"])).toBe("Caution");
    expect(label(["wheat"], ["Flour", "Sugar"])).toBe("Caution");
    expect(label(["palm oil"], ["Vegetable oil", "Salt"])).toBe("Caution");
    expect(label(["palm oil"], ["Margarine"])).toBe("Caution");
  });
  it("but not when the label says which one it is", () => {
    expect(label(["pork"], ["Beef gelatine"])).toBe("Good match");
    expect(label(["pork"], ["Bovine gelatine"])).toBe("Good match");
    expect(label(["pork"], ["Halal gelatine"])).toBe("Good match");
    expect(label(["pork"], ["White meat chicken"])).toBe("Good match");
    expect(label(["pork"], ["Chicken stock", "Beef sausage"])).toBe("Good match");
    expect(label(["beef"], ["Pork gelatine", "Chicken meat"])).toBe("Good match");
    expect(label(["barley"], ["Wheat flour", "Salt"])).toBe("Good match");
    expect(label(["rye"], ["Wheat flour", "Salt"], { allergyAdvice: "Contains gluten" })).toBe("Good match");
  });
  it("in its own brackets too: each ingredient is read with its sub-ingredients", () => {
    // Before, the flattened text lost which bracket a word belonged to: these were Caution.
    expect(label(["palm oil"], ["Vegetable oil (sunflower seed)", "Salt"])).toBe("Good match");
    expect(label(["palm oil"], ["Vegetable oil (Soy bean/Sunflower)"])).toBe("Good match");
    expect(label(["palm oil"], ["Margarine (rapeseed oil, water, salt)"])).toBe("Good match");
    expect(label(["pork"], ["Gelatine (beef)", "Sugar"])).toBe("Good match");
    expect(label(["pork"], ["Stock (chicken, salt)"])).toBe("Good match");
    expect(label(["barley"], ["Noodles (wheat flour, salt)"])).toBe("Good match");
    expect(label(["rye"], ["Flour (wheat)", "Wholewheat flour"])).toBe("Good match");
  });
  it("a bracket that doesn't say what it is leaves the word a possible source", () => {
    expect(label(["palm oil"], ["Vegetable oil (contains antioxidant E319)"])).toBe("Caution");
    expect(label(["palm oil"], ["Margarine (vegetable oils, salt)"])).toBe("Caution");
    expect(label(["palm oil"], ["Vegetable oil (sunflower)", "Shortening"])).toBe("Caution");
    expect(label(["pork"], ["Seasoning (beef fat, gelatine)"])).toBe("Caution");
    expect(label(["pork"], ["Chicken stock", "Gelatine"])).toBe("Caution");
    expect(label(["palm oil"], ["Vegetable oil (sunflower, palm)"])).toBe("Not suitable");
    expect(label(["palm oil"], ["Vegetable oil (contains one or more of the following: canola, palm, soybean)"])).toBe("Not suitable");
  });
  it('a summary word alone is still a possible source ("contains gluten" with no grain named)', () => {
    expect(label(["wheat"], ["Starch", "Salt"], { allergyAdvice: "Contains gluten" })).toBe("Caution");
    expect(label(["cashew"], ["Sugar"], { allergyAdvice: "Contains tree nuts" })).toBe("Caution");
  });
  it('"may contain" is a trace: Caution', () => {
    const a = assess(product(["Rice"], { mayContain: "May contain peanuts" }), avoid("groundnut"));
    expect(matchLabel(a)).toBe("Caution");
    expect(a.evidence[0]?.code).toBe("trace");
    expect(a.evidence[0]?.text).toContain('you avoid "groundnut"');
    expect(label(["cashew"], ["Rice"], { mayContain: "May contain nuts" })).toBe("Caution");
    expect(label(["cashew"], ["Rice"], { mayContain: "May contain cashew nuts" })).toBe("Caution");
    expect(label(["pork"], ["Rice"], { mayContain: "May contain milk" })).toBe("Good match");
  });
});

describe("things that only sound like it", () => {
  it("the reviewed lists' exclusions come with them", () => {
    expect(label(["dairy"], ["Coconut milk", "Cocoa butter", "Peanut butter"])).toBe("Good match");
    expect(label(["corn"], ["Black peppercorns", "Corned beef"])).toBe("Good match");
    expect(label(["nuts"], ["Nutmeg", "Coconut", "Tiger nut"])).toBe("Good match");
    expect(label(["alcohol"], ["Rum flavour", "White wine vinegar"])).toBe("Good match");
    expect(label(["peanut"], ["Peanut-free flour"])).toBe("Good match");
    expect(label(["wheat"], ["Buckwheat flour"])).toBe("Good match");
    expect(label(["wheat"], ["Gluten-free flour"])).toBe("Good match");
  });
  it("meat", () => {
    expect(label(["meat"], ["Vegetable stock", "Coconut meat", "Fish gelatine", "Cod liver oil", "Nutmeat"])).toBe("Good match");
    expect(label(["meat"], ["Soya meat", "Vegetarian sausage", "Microbial rennet", "Stockfish"])).toBe("Good match");
    expect(label(["meat"], ["Hen eggs", "Goat's milk", "Milk", "Suya spice"])).toBe("Good match");
    expect(label(["meat"], ["Meat-free mince"])).toBe("Good match");
  });
  it("pork, beef, poultry, lamb and goat", () => {
    expect(label(["pork"], ["Turkey ham", "Beef bacon", "Graham flour", "Pigeon peas", "Hamburger bun"])).not.toBe("Not suitable");
    expect(label(["pork"], ["Graham flour", "Pigeon peas", "Pigment", "Marmalade"])).toBe("Good match");
    expect(label(["beef"], ["Beef tomatoes", "Vegetable suet", "Cow's milk", "Oxidised starch"])).toBe("Good match");
    expect(label(["poultry"], ["Chicken eggs", "Chickpeas", "Duck egg"])).toBe("Good match");
    expect(label(["goat"], ["Goat's milk", "Goat cheese", "Sheep's milk", "Lamb's lettuce"])).toBe("Good match");
  });
  it("palm oil", () => {
    expect(label(["palm oil"], ["Palm sugar", "Dates (date palm)", "Hearts of palm", "Palm wine"])).toBe("Good match");
    expect(label(["palm oil"], ["Sunflower oil", "Olive oil", "Groundnut oil"])).toBe("Good match");
    expect(label(["palm oil"], ["Palm oil free spread", "Rapeseed oil"])).toBe("Good match");
  });
});

describe("only names of the thing itself are read as a concept", () => {
  it("a product or part isn't its group", () => {
    for (const w of ["butter", "honey", "wine", "bacon", "ham", "chicken", "tuna", "flour", "palm", "oil"]) expect(ids(w), w).toEqual([]);
    expect(label(["butter"], ["Skimmed milk"])).toBe("Good match");
    expect(label(["chicken"], ["Turkey"])).toBe("Good match");
    expect(label(["bacon"], ["Smoked bacon"])).toBe("Not suitable");
  });
  it("a phrase that contains a name isn't the name", () => {
    for (const w of ["peanut butter", "coconut milk", "corned beef", "fish sauce", "pork pie", "wheat germ oil", "palm sugar"]) expect(ids(w), w).toEqual([]);
  });
  it("water, and words nobody has a list for, stay plain words", () => {
    for (const w of ["water", "onion", "garlic", "halal", "kosher", "vegan", ""]) expect(ids(w), w).toEqual([]);
    expect(label(["onion"], ["Onion powder"])).toBe("Not suitable");
  });
  it("a ticked allergy, or anything under it, isn't checked a second time", () => {
    const a = assess(product(["Peanuts"]), { conditions: [], sensitivities: ["peanut"], customAvoid: ["groundnut"] });
    expect(a.evidence.filter((e) => /peanut/i.test(e.text))).toHaveLength(1);
    expect(a.evidence[0]?.code).toBe("allergen");
    const b = assess(product(["Mixed nuts"]), { conditions: [], sensitivities: ["tree_nuts"], customAvoid: ["cashew"] });
    expect(b.evidence.filter((e) => e.code === "possible" || e.code === "allergen")).toHaveLength(1);
  });
  it("no ingredient list still means it couldn't be checked", () => {
    expect(label(["groundnut"], [])).toBe("Not enough data");
    expect(label(["pork"], [])).toBe("Not enough data");
  });
});

describe("the vocabulary is consistent", () => {
  it("ids are unique, parents exist, and every concept has a name and words", () => {
    const seen = new Set<string>();
    for (const c of VOCABULARY) {
      expect(seen.has(c.id), c.id).toBe(false);
      seen.add(c.id);
      if (c.parent) expect(concept(c.parent), `${c.id} → ${c.parent}`).toBeTruthy();
      expect(c.names.length, c.id).toBeGreaterThan(0);
      const words = c.list ? lists(c.list) : { terms: c.terms ?? [] };
      expect(words?.terms.length, c.id).toBeGreaterThan(0);
    }
  });
  it("every list a concept points to exists in the rules", () => {
    for (const c of VOCABULARY)
      if (c.list) expect(c.list.kind === "sensitivity" ? DEFAULT_RULES.lexicons[c.list.id] : DEFAULT_RULES.signals?.[c.list.id], c.id).toBeTruthy();
  });
  it("a typed name never means two unrelated concepts", () => {
    for (const c of VOCABULARY) for (const name of c.names) expect(ids(name), name).toEqual([c.id]);
  });
  it("a name is found by its own concept's words (nothing is promised that isn't checked)", () => {
    for (const c of VOCABULARY)
      for (const name of c.names) {
        const r = checkConcept(c, matchText([name]), "", lists);
        expect(r.contains, `${name} → ${c.id}`).not.toEqual([]);
      }
  });
  it("a member's words are words of the reviewed list above it, so it never flags more than the list would", () => {
    for (const c of VOCABULARY) {
      const parent = c.parent ? concept(c.parent) : undefined;
      if (!parent?.list) continue;
      const reviewed = new Set(lists(parent.list)!.terms.map((t) => t.toLowerCase()));
      for (const t of c.terms ?? []) expect(reviewed.has(t.toLowerCase()), `${t} (${c.id}) in ${parent.id}`).toBe(true);
      expect(c.possible ?? []).toEqual([]);
    }
  });
  it("no word is both a term and an exclusion of the same concept", () => {
    for (const c of VOCABULARY) for (const t of c.terms ?? []) expect((c.exclusions ?? []).map((x) => x.toLowerCase()), c.id).not.toContain(t.toLowerCase());
  });
  it("group words point to concepts, and are a term or possible term of each (seafood adds fish)", () => {
    for (const [word, members] of Object.entries(CONCEPT_GROUPS))
      for (const id of members) {
        const c = concept(id);
        expect(c?.list, id).toBeTruthy();
        if (word === "seafood" && id === "fish") continue;
        const w = lists(c!.list!)!;
        expect(findTerms(word, [...w.terms, ...w.possible]), `${word} → ${id}`).not.toEqual([]);
      }
  });
});

describe("the product side: what a label is read as", () => {
  it("lists the concepts a label contains, may contain and possibly contains", () => {
    const list = ["Wheat flour", "Vegetable oil", "Sugar", "Gelatine", "Whey powder", "Salt"];
    const r = conceptsIn(matchText(list), "May contain peanuts", lists, matchNodes(list));
    expect(r.contains).toEqual(expect.arrayContaining(["gluten", "wheat", "milk", "lactose", "added_sugar", "meat"]));
    expect(r.trace).toEqual(expect.arrayContaining(["peanut"]));
    expect(r.possible).toEqual(expect.arrayContaining(["pork", "beef", "palm_oil"]));
    for (const id of ["fish", "egg", "soy", "barley", "cashew", "alcohol"]) expect([...r.contains, ...r.trace, ...r.possible], id).not.toContain(id);
  });
  it("is the same answer as the avoid-word check, concept by concept", () => {
    const p = product(["Noodles (wheat flour, palm oil)", "Seasoning (salt, chicken fat, flavour enhancer E621)"]);
    const r = conceptsIn(matchText(p.ingredients), "", lists, matchNodes(p.ingredients));
    for (const c of VOCABULARY) {
      const got = matchLabel(assess(p, avoid(c.names[0]!)));
      if (r.contains.includes(c.id)) expect(got, c.id).toBe("Not suitable");
      else if (r.possible.includes(c.id)) expect(got, c.id).toBe("Caution");
    }
    expect(r.contains).toEqual(expect.arrayContaining(["wheat", "palm_oil", "poultry", "meat", "msg"]));
  });
});

describe("what the profile form shows", () => {
  it("lists only the words that are read as something more", () => {
    expect(avoidWordMeanings(["groundnut", "onion", " Shellfish ", "pork", "butter"])).toEqual([
      { word: "groundnut", checkedAs: ["peanut"] },
      { word: "Shellfish", checkedAs: ["crustaceans", "molluscs"] },
      { word: "pork", checkedAs: ["pork"] },
    ]);
  });
});

describe("recommendations follow", () => {
  it("an option with the avoided thing under another name is no longer offered", () => {
    const scanned = product(["Rice"], { id: "s", nutr: { energy_kcal: 480, fat_g: 25, saturates_g: 12, sugars_g: 30, salt_g: 2 } });
    const pool = [product(["Rice", "Peanuts"], { id: "a" }), product(["Rice", "Beans"], { id: "b" }), product(["Rice", "Lard"], { id: "c" }), product(["Rice", "Gelatine"], { id: "d" })];
    expect(recommend(scanned, pool, avoid("groundnut", "pork")).verified.map((x) => x.product.id)).toEqual(["b"]);
  });
});

it("is rules version 2026.11.10 or later", () => {
  const [y, m, n] = DEFAULT_RULES.version.split(".").map(Number) as [number, number, number];
  expect(y * 10000 + m * 100 + n).toBeGreaterThanOrEqual(20261100 + 10);
});
