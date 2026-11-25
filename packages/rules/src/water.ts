import { normalize } from "./lexicon";
import type { ConditionId, Evidence, HealthNeeds, Product } from "./types";

/**
 * Water (rules 2026.11.5).
 *
 * Plain water is the healthiest everyday drink, so it is recommended to everyone: it is never
 * "Not enough data" just because a bottle has no nutrition panel (most don't, and Open Food
 * Facts rarely has one). The safety gate still runs first: a declared water allergy
 * (aquagenic urticaria) or an avoid word makes it Not suitable.
 *
 * Only products that are plainly water get this: named or categorised as water, with no
 * ingredient other than water, carbon dioxide and minerals, and no calories or sugar. Tonic,
 * flavoured and coconut water are assessed like any drink, with a note saying why they
 * aren't the same as water.
 *
 * Sources: EFSA (2010) adequate intakes for water; EU Directive 2009/54/EC Annex III (sodium
 * in mineral water: < 20 mg/l "suitable for a low-sodium diet", > 200 mg/l "contains
 * sodium"); ESC 2021 / HFA 2024 heart failure (fluid limits 1.5–2 l/day for some patients);
 * KDOQI 2020 (fluid and potassium in advanced CKD and dialysis); Brown et al. 2007 (erosive
 * potential of flavoured sparkling water); US 21 CFR 172.575 (quinine ≤ 83 mg/l in tonic).
 */

export type WaterType = "still" | "sparkling" | "soda_water" | "tonic" | "flavoured" | "coconut";

/** Types treated as plain water: recommended to everyone, scored 100 unless the panel says otherwise. */
export const PLAIN_WATER: ReadonlySet<WaterType> = new Set(["still", "sparkling", "soda_water"]);

const WATER_NAME = /(?<![\p{L}])(?:water|waters|eau|agua|acqua|aqua|wasser)(?![\p{L}])/u;
/** Foods packed in water, and things called water that aren't drinks (waterleaf is a vegetable). */
const NOT_WATER = /\b(?:in|with) (?:spring |salted |lightly salted )?water\b|water ?melon|rose ?water|orange blossom|water ?leaf|water ?yam|water ?(?:biscuit|cracker|chestnut|cress)s?\b|ice cream|water ?bread/u;
const TONIC = /\btonic\b/u;
const COCONUT = /\bcoconut\b/u;
const SODA = /\bsoda water\b|\bclub soda\b|\bseltzer\b/u;
const SPARKLING = /\bsparkling\b|\bcarbonated\b|\bfizzy\b|\bgassy\b|\bpetillante\b|\bgazeuse\b|\bcon gas\b|\bfrizzante\b|\bwith gas\b/u;
// Includes drinks with "water" in the name that aren't water (re-audit R10: "Barley Water" with no
// panel was "Recommended: plain water", also for coeliac disease and diabetes).
const FLAVOURED = /\bflavou?r|\blemon\b|\blime\b|\borange\b|\bberry\b|\bstrawberry\b|\bpeach\b|\bfruit|\bvitamin|\binfused\b|\bcucumber\b|\bmint\b|\bginger\b|\b(?:barley|malt|drink|sweet|sweetened|sugar|juice|cola|energy|gripe|rice|honey|milk|tea|coffee|zobo|kunu|aloe|glucose|protein|isotonic|sports?|electrolytes?|cocoa|chocolate|syrup|cordial|squash|apple|mango|pineapple|grape|cherry|hibiscus|herbal|detox|collagen|maple|birch|cactus|oat|tamarind|sugarcane|cane)\b/u;

/**
 * Words allowed in a plain water's ingredient list, removed before checking that nothing is
 * left. Includes the words of a nutrition panel, because some records have the panel pasted
 * into the ingredients field.
 */
const ALLOWED = [
  "natural mineral water", "mineral water", "spring water", "drinking water", "table water", "purified water", "treated water",
  "carbonated water", "sparkling water", "soda water", "water", "carbon dioxide", "co2", "e290", "minerals", "mineral salts",
  "added minerals", "for taste", "calcium chloride", "magnesium chloride", "magnesium sulphate", "magnesium sulfate",
  "potassium bicarbonate", "sodium bicarbonate", "potassium chloride", "calcium carbonate", "sodium chloride", "salt",
  "zinc sulphate", "zinc sulfate", "sodium", "calcium", "magnesium", "potassium", "bicarbonate", "chloride", "sulphate", "sulfate",
  "ozone", "ozonated", "uv", "treated", "purified", "filtered", "demineralised", "demineralized", "deionised", "deionized",
  "distilled", "alkaline", "natural", "pure", "table", "drinking", "spring", "carbonated", "sparkling", "added", "and", "with",
  "nutrition", "facts", "serving", "servings", "size", "per", "container", "amount", "calories", "total", "fat", "carbohydrate",
  "carbohydrates", "protein", "sugars", "sugar", "daily", "value", "fl", "oz", "mg", "kcal", "ml", "cl", "litre", "liter",
];
const ALLOWED_RE = new RegExp(`(?<![\\p{L}])(?:${ALLOWED.sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?![\\p{L}])`, "gu");

const has = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);

export interface WaterClass {
  type: WaterType;
  /** The product has no ingredient list; plain water's single ingredient was assumed. */
  implied: boolean;
}

/** null = not a water product. */
export function classifyWater(p: Product): WaterClass | null {
  const name = normalize(p.name);
  const named = WATER_NAME.test(name) || SODA.test(name);
  if (!named && p.categoryId !== "water") return null;
  if (NOT_WATER.test(name)) return null;
  // A "water" that is clearly food (mushrooms in water slipped through) isn't a drink.
  if (p.kind === "food" && p.categoryId !== "water" && !/\b\d+(?:[.,]\d+)?\s?(?:ml|cl|l|litres?|liters?)\b/u.test(name) && !/\b(?:table|drinking|spring|mineral|pure|bottled|sparkling|soda|purified) water\b/u.test(name))
    return null;
  if (COCONUT.test(name)) return { type: "coconut", implied: false };
  if (TONIC.test(name)) return { type: "tonic", implied: false };

  const text = normalize(p.ingredients.join(", "));
  const leftover = text.replace(ALLOWED_RE, " ").replace(/[^\p{L}]+/gu, " ").trim();
  // Anything else in the list (sugar is in ALLOWED only as a panel word, so check it apart).
  const sweetened = /(?<![\p{L}])(?:sugar|sugars|syrup|sweetener|juice|flavou?r\w*|acid)(?![\p{L}])/u.test(text.replace(/sugars?\s*[:-]?\s*0(?:[.,]0+)?\s*g?/gu, " "));
  const caloric = (has(p.nutr.energy_kcal) && p.nutr.energy_kcal > 4) || (has(p.nutr.sugars_g) && p.nutr.sugars_g > 0.5);
  const nutritionDump = /nutrition facts/u.test(text);
  if (FLAVOURED.test(name) || caloric || (!nutritionDump && (sweetened || leftover.split(" ").some((w) => w.length >= 3)))) return { type: "flavoured", implied: false };

  const implied = p.ingredients.length === 0;
  if (SODA.test(name) || /sodium bicarbonate|sodium chloride/u.test(text)) return { type: "soda_water", implied };
  if (SPARKLING.test(name) || /carbon dioxide|carbonated|(?<![\p{L}\p{N}])e290|co2/u.test(text)) return { type: "sparkling", implied };
  return { type: "still", implied };
}

const any = (needs: HealthNeeds, ...cs: ConditionId[]) => cs.some((c) => needs.conditions.includes(c));

/** Sodium mg per litre from salt g per 100 ml (salt = sodium × 2.5). */
const sodiumMgL = (salt: number) => Math.round((salt / 2.5) * 1000 * 10);

/** Over this sodium (mg per litre) a water "contains sodium" (Directive 2009/54/EC Annex III). */
const SODIUM_HIGH_MG_L = 200;

/**
 * Why plain water isn't the best choice for someone limiting salt (audit M5), or null:
 * "high": the label shows over 200 mg sodium per litre; "unknown": soda water (usually has
 * added sodium salts) with no sodium value on record. assess() keeps such water below Good.
 */
export function waterSodiumConcern(w: WaterClass, p: Product, needs: HealthNeeds): "high" | "unknown" | null {
  if (!PLAIN_WATER.has(w.type) || !any(needs, "hypertension", "kidney", "heart")) return null;
  const salt = p.nutr.salt_g;
  if (has(salt)) return salt * 4000 > SODIUM_HIGH_MG_L ? "high" : null;
  return w.type === "soda_water" ? "unknown" : null;
}

/** Evidence for a water product: positives first, then notes. */
export function waterEvidence(w: WaterClass, p: Product, needs: HealthNeeds): Evidence[] {
  const out: Evidence[] = [];
  const salt = p.nutr.salt_g;
  const saltLimited = any(needs, "hypertension", "kidney", "heart");
  const fluidLimited = any(needs, "kidney", "heart");
  const sodium = waterSodiumConcern(w, p, needs);

  if (!PLAIN_WATER.has(w.type)) {
    if (w.type === "tonic")
      out.push({
        code: "note",
        text: "Tonic water isn't plain water: it usually has added sugar and contains quinine (up to 83 mg per litre). Don't count it as water, and avoid it if you've been told to avoid quinine (for example with G6PD deficiency or some heart rhythm problems).",
      });
    else if (w.type === "coconut")
      out.push(
        any(needs, "kidney")
          ? { code: "note", text: "Coconut water is naturally high in potassium (about 250 mg per 100 ml). Kidney diets often limit potassium, so ask your care team before drinking it regularly." }
          : { code: "note", text: "Coconut water hydrates and has natural sugars and potassium. Unsweetened is best; plain water is still the everyday choice." },
      );
    else out.push({ code: "note", text: "Flavoured water isn't the same as plain water: check it for added sugar, sweeteners and acids. Plain water is the better everyday choice." });
    if (fluidLimited) out.push(FLUID_NOTE);
    return out;
  }

  // Not "Recommended" to someone limiting salt when the sodium is high or unknown (audit M5).
  out.push(
    sodium
      ? {
          code: "note",
          text:
            sodium === "high"
              ? "This water hydrates with no sugar and no calories, but it's high in sodium for a low-salt diet."
              : "Soda water hydrates with no sugar and no calories, but it usually has added sodium and there's no sodium value on record.",
        }
      : {
          code: "positive",
          text:
            w.type === "still"
              ? "Recommended: plain water is the healthiest everyday drink. It hydrates with no sugar, no calories and nothing to limit."
              : w.type === "sparkling"
                ? "Recommended: sparkling water hydrates just as well as still water, with no sugar and no calories."
                : "Soda water hydrates like plain water, with no sugar and no calories.",
        },
  );
  if (any(needs, "diabetes", "weight", "fatty_liver"))
    out.push({ code: "positive", text: "The best swap for sugary drinks: water doesn't raise blood sugar and adds no calories." });

  if (has(salt) && saltLimited) {
    if (salt * 4000 > SODIUM_HIGH_MG_L)
      out.push({ code: "note", text: `This water has about ${sodiumMgL(salt)} mg of sodium per litre; over 200 mg per litre counts as "contains sodium". If you limit salt, choose one with 20 mg per litre or less.` });
    else if (salt * 4000 < 20) out.push({ code: "positive", text: "Very low in sodium (under 20 mg per litre): suitable for a low-sodium diet." });
  }
  if (w.type === "soda_water")
    out.push({
      code: "note",
      text: saltLimited
        ? "Soda water usually has added sodium salts (such as sodium bicarbonate). As you limit salt, plain still or sparkling water is the better choice, or check the sodium on the label."
        : "Soda water usually has added sodium salts (such as sodium bicarbonate); plain sparkling water has none.",
    });
  if (w.type !== "still")
    out.push({
      code: "note",
      text: "The bubbles make it slightly acidic. Plain sparkling water is unlikely to harm teeth, but flavoured sparkling waters (with citric acid) can wear enamel. Fizz can cause bloating or reflux in some people: switch to still water if it does.",
    });

  out.push(
    fluidLimited
      ? FLUID_NOTE
      : {
          code: "note",
          text: "Adults need about 2 litres of water a day (women) to 2.5 litres (men) from food and drinks, roughly 1.6 to 2 litres of it from drinks, and more in hot weather or when active. Pale yellow urine is a simple sign you're drinking enough.",
        },
  );
  if (w.implied && (needs.sensitivities.length > 0 || (needs.customAvoid?.length ?? 0) > 0))
    out.push({ code: "note", text: "No ingredient list on record. Plain water has no allergens to check, but read the label in case it's flavoured." });
  out.push({ code: "note", text: "Buy sealed bottles or sachets with a NAFDAC registration number, and keep them out of direct sun." });
  return out;
}

const FLUID_NOTE: Evidence = {
  code: "note",
  text: "If your doctor or dialysis team has set a fluid limit (common with advanced kidney disease, dialysis or severe heart failure), count every drink, water included, towards it. Otherwise water is the best drink for you.",
};

/** For other drinks: point to water as the swap, and remind people on a fluid limit. */
export function drinkEvidence(p: Product, needs: HealthNeeds, sugarsLow: number, sugarsHigh: number): Evidence[] {
  if (p.kind !== "drink") return [];
  const out: Evidence[] = [];
  const sugar = p.nutr.sugars_g;
  if (has(sugar) && (sugar > sugarsHigh || (sugar > sugarsLow && any(needs, "diabetes", "weight", "fatty_liver"))))
    out.push({ code: "note", text: "Plain water is the best swap for sugary drinks: no sugar and no calories." });
  // Worded for the condition ticked (Retest 2 R4: a heart profile was told about dialysis).
  if (any(needs, "kidney")) out.push({ code: "note", text: "This counts towards any fluid limit your doctor or dialysis team has set." });
  else if (any(needs, "heart")) out.push({ code: "note", text: "If your doctor has set a fluid limit for heart failure, this counts towards it." });
  return out;
}
