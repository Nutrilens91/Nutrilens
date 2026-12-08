import { CONDITION_TITLES } from "./names";
import { portionFor } from "./portion";
import type { ConditionId, Evidence, HealthNeeds, NutrientKey, Product, RulesConfig, SignalId } from "./types";
import { ANY_RED_CAP } from "./types";

/**
 * The rest of the label (rules 2026.11.25, fix plan P0-03, P2-18…P2-27).
 *
 * The weighted score covers five nutrients. Conditions need more: carbohydrate for diabetes,
 * sodium in mg for blood pressure, trans fat and cholesterol for the heart, potassium,
 * phosphorus and protein for the kidneys, caffeine and alcohol for pregnancy. This module reads
 * them where the label gives them, and when a value a condition depends on isn't on record it
 * says which condition's check is incomplete, by name. It never invents a value.
 *
 * Carbohydrate bands (per 100 g): low ≤ 15 g, high > 45 g. NutriLens guidance from the
 * glycaemic-load literature (a 70 g pack of noodles at 60 g/100 g is about 42 g of carbohydrate,
 * as much as three slices of bread); needs dietitian sign-off.
 */

export const CARB_BANDS: Readonly<Record<"food" | "drink", readonly [number, number]>> = { food: [15, 45], drink: [5, 11.25] };
/** Carbohydrate in one serving above which it is high, whatever it is per 100 g (Retest 1 P2-18). */
export const CARBS_PER_SERVING_HIGH = 30;
/** Sugar in one drink above which it is a Poor match with diabetes (half the WHO 50 g limit). */
export const SUGAR_PER_DRINK_HIGH = 25;
/**
 * Sugar per 100 ml above which a drink is a sugary drink: at most Fair for everyone, and Not
 * suitable with diabetes, prediabetes or weight loss (fix list 2026-11-28 P1-1: Coca-Cola at
 * 10.6 g per 100 ml was "Poor 45%" with "Diabetes: sugar medium").
 */
export const SUGARY_DRINK_SUGAR = 5;
/** Conditions for which a sugary drink is Not suitable, not merely a poor match (P1-1). */
export const SUGARY_DRINK_NOT_SUITABLE: readonly ConditionId[] = ["diabetes", "prediabetes", "weight"];

/** True when a drink is over SUGARY_DRINK_SUGAR per 100 ml, or over SUGAR_PER_DRINK_HIGH in one serving. */
export function isSugaryDrink(p: Pick<Product, "kind" | "nutr" | "servingSize" | "packSize" | "categoryId">): boolean {
  const sugar = p.nutr.sugars_g;
  if (p.kind !== "drink" || !num(sugar)) return false;
  if (sugar > SUGARY_DRINK_SUGAR) return true;
  const serving = servingOf(p);
  return serving !== null && (sugar * serving.size) / 100 > SUGAR_PER_DRINK_HIGH;
}

/** Per 100 g/ml levels that raise a concern. NutriLens guidance pending dietitian review. */
export const EXTENDED_LIMITS = {
  /** Trans fat: NAFDAC Fats and Oils Regulations 2022 limit industrial trans fat to 2 g per 100 g of fat. */
  transFatShareOfFat: 2,
  transFatG: 0.5,
  cholesterolMg: 100,
  /** Kidney: high-potassium foods are usually over 200 mg per portion (NKF); over 300 mg/100 g. */
  potassiumMg: 300,
  phosphorusMg: 250,
  /** Pregnancy: under 200 mg caffeine a day (WHO); half of that in one serving is a lot. */
  caffeinePerServingMg: 100,
  /** Over 0.5% ABV counts as an alcoholic drink. */
  alcoholAbv: 0.5,
  /** 15% of the EU nutrient reference value per 100 g: "a source of". */
  ironMg: 2.1,
  calciumMg: 120,
  folateUg: 30,
} as const;

export interface ExtendedResult {
  /** Shown before everything else (type 1: carbohydrate per serving for insulin). */
  lead: Evidence[];
  /** Concerns that lower the score or the status ("high", "ingredient"). */
  concerns: Evidence[];
  /** Information lines: per serving, sodium in mg, positives, per-condition summaries. */
  notes: Evidence[];
  /** "Diabetes check incomplete: no carbohydrate value on record." */
  incomplete: string[];
  penalty: number;
  bonus: number;
  /** Highest score allowed (a key value missing, or very high carbohydrate). */
  cap: number | null;
  capText: string | null;
  caution: boolean;
  block: boolean;
  /** A sugary drink with diabetes, prediabetes or weight loss (P1-1): Not suitable, with this reason. */
  sugaryBlock: Evidence | null;
}

const num = (v: number | null | undefined): v is number => typeof v === "number" && Number.isFinite(v);
const r1 = (v: number) => Math.round(v * 10) / 10;
const fmt = (v: number) => (v >= 100 ? Math.round(v).toLocaleString("en-GB") : String(r1(v)));

/** One serving: the label's serving size, a small-portion default, or a single-serve pack. */
export function servingOf(p: Pick<Product, "servingSize" | "packSize" | "kind" | "categoryId">): { size: number; label: string } | null {
  const unit = p.kind === "drink" ? "ml" : "g";
  const portion = portionFor(p);
  if (portion) return { size: portion.size, label: portion.label };
  if (num(p.servingSize) && p.servingSize > 0 && p.servingSize <= 1000) return { size: p.servingSize, label: `one serving (${p.servingSize} ${unit})` };
  // A single-serve pack is eaten at once (same limits as the pack notes in signals.ts).
  if (num(p.packSize) && p.packSize > 0 && p.packSize <= (p.kind === "drink" ? 600 : 250)) return { size: p.packSize, label: `one pack (${p.packSize} ${unit})` };
  return null;
}

export function evaluateExtended(
  p: Product,
  needs: HealthNeeds,
  rules: RulesConfig,
  opts: { plainWater?: boolean; flags?: readonly SignalId[]; scored?: { product: Product; rules: RulesConfig } } = {},
): ExtendedResult {
  const out: ExtendedResult = { lead: [], concerns: [], notes: [], incomplete: [], penalty: 0, bonus: 0, cap: null, capText: null, caution: false, block: false, sugaryBlock: null };
  const has = (c: ConditionId) => needs.conditions.includes(c);
  const any = (...cs: ConditionId[]) => cs.some(has);
  if (!needs.conditions.length || opts.plainWater) return out;

  const unit = p.kind === "drink" ? "ml" : "g";
  const per = `per 100 ${unit}`;
  const serving = servingOf(p);
  const inServing = (v: number, u: string) => (serving ? `, about ${fmt((v * serving.size) / 100)} ${u} in ${serving.label}` : "");
  const x = p.extra ?? {};
  const missing = new Map<ConditionId, string[]>();
  const miss = (c: ConditionId, what: string) => {
    if (!has(c)) return;
    const list = missing.get(c) ?? [];
    if (!list.includes(what)) list.push(what);
    missing.set(c, list);
  };
  const capAt = (cap: number, text: string) => {
    if (out.cap === null || cap < out.cap) {
      out.cap = cap;
      out.capText = text;
    }
  };
  const moderateCap = rules.anyRedCap ?? ANY_RED_CAP;

  // ---- sugary drinks with diabetes, prediabetes or weight loss: Not suitable (fix list
  // 2026-11-28 P1-1). Before, Coca-Cola was "Poor 45%" with the line "Diabetes: sugar medium",
  // because 10.6 g per 100 ml sits just under the 11.25 g "high" line.
  const sugaryBlocked = isSugaryDrink(p) && any(...SUGARY_DRINK_NOT_SUITABLE);
  if (sugaryBlocked) {
    const sugar = p.nutr.sugars_g as number;
    const bottle = serving ? (sugar * serving.size) / 100 : null;
    const conds = SUGARY_DRINK_NOT_SUITABLE.filter(has);
    const names = conds.map((c) => CONDITION_TITLES[c].toLowerCase()).join(" and ");
    const why = any("diabetes", "prediabetes")
      ? "Sugary drinks raise blood sugar fast."
      : "Sugary drinks add a lot of calories without filling you up.";
    // assess() applies it, unless the record's values are under review: then they can't be trusted.
    out.sugaryBlock = {
      code: "ingredient",
      text: `Your health profile includes ${names}, so this sugary drink isn't suitable for you: ${fmt(sugar)} g of sugar per 100 ml${bottle !== null ? `, about ${fmt(bottle)} g in ${serving?.label ?? "one drink"}` : ""}. ${why} Choose water or an unsweetened drink instead.`,
    };
  }

  // ---- carbohydrate (diabetes, prediabetes, type 1, low carb): foods; a drink's sugar covers it.
  const carbNeeds: ConditionId[] = ["diabetes", "prediabetes", "diabetes_t1", "low_carb"];
  if (any(...carbNeeds)) {
    const c = p.carbs_g;
    if (num(c)) {
      const fibre = num(p.fibre_g) ? p.fibre_g : null;
      const net = fibre !== null && fibre > 0 ? ` (${fmt(Math.max(0, c - fibre))} g after fibre)` : "";
      const [lo, hi] = CARB_BANDS[p.kind];
      const level = c <= lo ? "low" : c > hi ? "high" : "medium";
      if (has("diabetes_t1"))
        out.lead.push({
          code: "note",
          text: serving
            ? `Carbohydrate: about ${fmt((c * serving.size) / 100)} g in ${serving.label} (${fmt(c)} g ${per}${net}). Use it to count carbohydrate for your insulin.`
            : `Carbohydrate: ${fmt(c)} g ${per}${net}. Weigh your portion to count it for your insulin.`,
        });
      // Per serving too (Retest 1 P2-18): over 30 g in one serving is high whatever it is per 100 g.
      const perServing = serving ? (c * serving.size) / 100 : null;
      if (p.kind === "food" && perServing !== null && perServing > CARBS_PER_SERVING_HIGH && level !== "high") {
        const sentence = `High carbohydrate per serving: about ${fmt(perServing)} g in ${serving?.label ?? "one serving"} (${fmt(c)} g ${per}${net}).`;
        if (any("diabetes", "prediabetes", "low_carb")) {
          out.concerns.push({ code: "high", text: `${sentence} Over ${CARBS_PER_SERVING_HIGH} g in one serving raises blood sugar a lot.` });
          out.penalty += has("diabetes") || has("low_carb") ? 10 : 5;
          if (has("low_carb")) capAt(rules.redCap, `Score capped at ${rules.redCap}% because one serving is high in carbohydrate for a low-carb diet.`);
          else if (has("diabetes")) capAt(moderateCap, `Score capped at ${moderateCap}% because one serving has over ${CARBS_PER_SERVING_HIGH} g of carbohydrate.`);
        }
      } else if (p.kind === "food") {
        const sentence = `${level === "high" ? "High carbohydrate" : level === "medium" ? "Medium carbohydrate" : "Low carbohydrate"}: ${fmt(c)} g ${per}${net}${inServing(c, "g")}.`;
        if (level === "high" && any("diabetes", "prediabetes", "low_carb")) {
          out.concerns.push({ code: "high", text: `${sentence} Starch raises blood sugar as well as sugar does, so count the carbohydrate, not only the sugar.` });
          out.penalty += has("diabetes") || has("low_carb") ? 10 : 5;
          if (has("low_carb")) capAt(rules.redCap, `Score capped at ${rules.redCap}% because the carbohydrate is high for a low-carb diet.`);
          else if (has("diabetes")) capAt(moderateCap, `Score capped at ${moderateCap}% because the carbohydrate is high: not a good match with diabetes.`);
        } else if (level === "medium" && any("diabetes", "prediabetes", "low_carb")) {
          out.notes.push({ code: "note", text: `${sentence} Watch the portion.` });
          if (has("low_carb")) out.penalty += 10;
        } else if (level === "low" && any("diabetes", "prediabetes", "low_carb")) {
          out.notes.push({ code: "positive", text: sentence });
        }
      }
    } else if (p.kind === "food") {
      for (const cond of carbNeeds) miss(cond, "carbohydrate");
      if (any("diabetes", "low_carb"))
        capAt(moderateCap, `Score capped at ${moderateCap}% because there's no carbohydrate value on record, and your check depends on it.`);
    }
    // Sugary drinks (Retest 1 replay: Coca-Cola at 10.6 g per 100 ml was "Good match 78" for
    // diabetes, just under the "high" line). As for options (P0-02): a drink above 2.5 g sugar
    // per 100 ml isn't a Good match, and over 25 g in one bottle is a Poor one.
    const sugar = p.nutr.sugars_g;
    // Only "medium" drinks: a "high" one is already capped and explained by the nutrient score.
    const [sLo, sHi] = rules.thresholds.drink.sugars_g;
    if (!sugaryBlocked && p.kind === "drink" && num(sugar) && sugar > sLo && sugar <= sHi && any("diabetes", "prediabetes", "low_carb", "diabetes_t1")) {
      const bottle = serving ? (sugar * serving.size) / 100 : null;
      if (bottle !== null && bottle > SUGAR_PER_DRINK_HIGH) {
        out.concerns.push({ code: "high", text: `Sugary drink: about ${fmt(bottle)} g of sugar in ${serving?.label ?? "one drink"}. Sugary drinks raise blood sugar fast.` });
        capAt(rules.redCap, `Score capped at ${rules.redCap}% because one ${(serving?.label ?? "one drink").replace(/^one /, "")} has over ${SUGAR_PER_DRINK_HIGH} g of sugar.`);
      } else capAt(moderateCap, `Score capped at ${moderateCap}% because a drink with more than ${rules.thresholds.drink.sugars_g[0]} g sugar per 100 ml isn't a good match with diabetes.`);
    }
    if (num(x.added_sugars_g) && any("diabetes", "prediabetes"))
      out.notes.push({ code: "note", text: `Added sugar: ${fmt(x.added_sugars_g)} g ${per}${inServing(x.added_sugars_g, "g")}.` });
  }

  // ---- sugary drinks beyond diabetes (Retest 3 S1): with heart disease, gout or fatty liver,
  // Pepsi Cola (about 35 g sugar a can) was "Good match 86%" and Lucozade and
  // Pepsi were offered as healthier options. Same lines as for diabetes: a drink above 2.5 g
  // sugar per 100 ml isn't a Good match, and a high-sugar drink or over 25 g in one drink is Poor.
  const SUGARY_DRINK_WHY: Partial<Record<ConditionId, string>> = {
    heart: "Free sugars add to heart risk; WHO advises under 50 g a day, and less is better.",
    gout: "Sugary drinks, especially with fructose, raise uric acid and are linked with gout attacks.",
    fatty_liver: "Sugary drinks are linked with liver fat; liver guidelines advise cutting them out.",
  };
  const sugaryConds = (Object.keys(SUGARY_DRINK_WHY) as ConditionId[]).filter(has);
  if (p.kind === "drink" && sugaryConds.length && !any(...carbNeeds) && num(p.nutr.sugars_g)) {
    const sugar = p.nutr.sugars_g;
    const [sLo, sHi] = rules.thresholds.drink.sugars_g;
    if (sugar > sLo) {
      const bottle = serving ? (sugar * serving.size) / 100 : null;
      const names = sugaryConds.map((c) => CONDITION_TITLES[c]?.toLowerCase() ?? c).join(" and ");
      const why = SUGARY_DRINK_WHY[sugaryConds[0] as ConditionId] ?? "";
      if (sugar > sHi || (bottle !== null && bottle > SUGAR_PER_DRINK_HIGH)) {
        out.concerns.push({
          code: "high",
          text: `Sugary drink: ${bottle !== null ? `about ${fmt(bottle)} g of sugar in ${serving?.label ?? "one drink"}` : `${fmt(sugar)} g of sugar ${per}`}. ${why}`,
        });
        capAt(rules.redCap, `Score capped at ${rules.redCap}% because a drink this sugary isn't a good match with ${names}.`);
      } else {
        out.notes.push({ code: "note", text: `Contains sugar: ${fmt(sugar)} g ${per}${inServing(sugar, "g")}. ${why}` });
        capAt(moderateCap, `Score capped at ${moderateCap}% because a drink with more than ${sLo} g sugar per 100 ml isn't a good match with ${names}.`);
      }
    }
  }

  // ---- sodium in mg (blood pressure, heart, kidney, older adults) (P2-04, P2-19)
  if (any("hypertension", "heart", "kidney", "elderly") && num(p.nutr.salt_g)) {
    const mg = num(x.sodium_mg) ? x.sodium_mg : p.nutr.salt_g * 400;
    const [lo] = rules.thresholds[p.kind].salt_g;
    if (p.nutr.salt_g > lo)
      out.notes.push({ code: "note", text: `Sodium: ${fmt(mg)} mg ${per}${inServing(mg, "mg")} (salt ${fmt(p.nutr.salt_g)} g = sodium × 2.5).` });
  } else if (any("hypertension", "heart", "kidney")) {
    for (const cond of ["hypertension", "heart", "kidney"] as ConditionId[]) miss(cond, "salt or sodium");
  }

  // ---- trans fat and cholesterol (high cholesterol, heart disease) (P2-05, P2-06, P2-21, P2-22)
  if (any("cholesterol", "heart")) {
    const tf = x.trans_fat_g;
    if (num(tf)) {
      const share = num(p.nutr.fat_g) && p.nutr.fat_g > 0 ? (tf / p.nutr.fat_g) * 100 : null;
      if (tf >= EXTENDED_LIMITS.transFatG || (share !== null && share > EXTENDED_LIMITS.transFatShareOfFat)) {
        out.concerns.push({
          code: "high",
          text: `Trans fat: ${fmt(tf)} g ${per}${share !== null ? ` (${fmt(share)}% of its fat; NAFDAC allows 2%)` : ""}. Trans fat raises LDL cholesterol.`,
        });
        if (!opts.flags?.includes("trans_fat")) out.penalty += 15;
      } else out.notes.push({ code: "note", text: `Trans fat: ${fmt(tf)} g ${per}.` });
    } else {
      miss("cholesterol", "trans fat");
      miss("heart", "trans fat");
    }
    // Retest 3 S2: spreads are rated per 10 g portion, where 42 g saturated fat per 100 g came
    // out "medium". For these two conditions a spread over twice the "high" level per 100 g is Poor.
    const sat = p.nutr.saturates_g;
    const satHigh = rules.thresholds.food.saturates_g[1];
    if (p.kind === "food" && portionFor(p) && num(sat) && sat > 2 * satHigh) {
      out.concerns.push({
        code: "high",
        text: `Very high in saturated fat: ${fmt(sat)} g per 100 g${inServing(sat, "g")}. Even small amounts add up for ${any("cholesterol") ? "high cholesterol" : "heart disease"}.`,
      });
      capAt(rules.redCap, `Score capped at ${rules.redCap}% because saturated fat is over twice the "high" level per 100 g.`);
    }
    const ch = x.cholesterol_mg;
    if (num(ch)) {
      if (ch > EXTENDED_LIMITS.cholesterolMg) {
        out.concerns.push({ code: "high", text: `High in cholesterol: ${fmt(ch)} mg ${per}${inServing(ch, "mg")}.` });
        out.penalty += 5;
      } else out.notes.push({ code: "note", text: `Cholesterol: ${fmt(ch)} mg ${per}.` });
    } else if (num(p.nutr.fat_g) && p.nutr.fat_g > 3) {
      miss("cholesterol", "cholesterol");
      miss("heart", "cholesterol");
    }
  }

  // ---- kidney: potassium, phosphorus, protein (P2-07, P2-08, P2-20)
  if (has("kidney")) {
    if (num(x.potassium_mg)) {
      if (x.potassium_mg > EXTENDED_LIMITS.potassiumMg) {
        out.concerns.push({ code: "high", text: `High in potassium: ${fmt(x.potassium_mg)} mg ${per}${inServing(x.potassium_mg, "mg")}. Ask your renal dietitian whether you need to limit potassium.` });
        out.penalty += 10;
      } else out.notes.push({ code: "note", text: `Potassium: ${fmt(x.potassium_mg)} mg ${per}.` });
    } else miss("kidney", "potassium");
    if (num(x.phosphorus_mg)) {
      if (x.phosphorus_mg > EXTENDED_LIMITS.phosphorusMg) {
        out.concerns.push({ code: "high", text: `High in phosphorus: ${fmt(x.phosphorus_mg)} mg ${per}${inServing(x.phosphorus_mg, "mg")}.` });
        out.penalty += 10;
      } else out.notes.push({ code: "note", text: `Phosphorus: ${fmt(x.phosphorus_mg)} mg ${per}.` });
    } else miss("kidney", "phosphorus (phosphate additives in the ingredients were checked)");
    if (num(p.protein_g)) out.notes.push({ code: "note", text: `Protein: ${fmt(p.protein_g)} g ${per}${inServing(p.protein_g, "g")}. How much protein you need depends on your kidney stage.` });
    else miss("kidney", "protein");
  }

  // ---- caffeine (P2-11)
  const caffeineNeeds: ConditionId[] = ["pregnancy", "breastfeeding", "infant", "heart", "hypertension", "ulcer", "gerd", "sickle_cell"];
  if (num(x.caffeine_mg) && x.caffeine_mg > 0 && any(...caffeineNeeds)) {
    const perServing = serving ? (x.caffeine_mg * serving.size) / 100 : null;
    const est = p.estimated?.includes("caffeine_mg") ? " (a typical amount for this kind of drink; the label doesn't say)" : "";
    const text = `Caffeine: about ${fmt(x.caffeine_mg)} mg ${per}${inServing(x.caffeine_mg, "mg")}${est}.`;
    if ((has("pregnancy") && perServing !== null && perServing > EXTENDED_LIMITS.caffeinePerServingMg) || has("infant")) {
      out.concerns.push({ code: "ingredient", text: `${text} ${has("infant") ? "Caffeine isn't recommended for children under 3." : "In pregnancy, keep caffeine under 200 mg a day."}` });
      out.caution = true;
    } else out.notes.push({ code: "note", text });
  }

  // ---- alcohol (P2-12)
  if (num(x.alcohol_abv) && x.alcohol_abv > EXTENDED_LIMITS.alcoholAbv) {
    const text = `Alcohol: ${fmt(x.alcohol_abv)}% ABV.`;
    if (any("pregnancy", "infant", "halal")) {
      out.concerns.push({ code: "ingredient", text: `${text} ${has("halal") ? "Alcohol isn't halal." : "No amount of alcohol is known to be safe here."}` });
      out.block = true;
    } else if (any("breastfeeding", "fatty_liver", "gout", "ulcer", "gerd", "sickle_cell")) {
      out.concerns.push({ code: "ingredient", text: `${text} Best avoided with your condition.` });
      out.caution = true;
    }
  }

  // ---- weight loss: calories per serving (P2-23)
  if (has("weight") && num(p.nutr.energy_kcal) && serving)
    out.notes.push({ code: "note", text: `About ${fmt((p.nutr.energy_kcal * serving.size) / 100)} kcal in ${serving.label}.` });

  // ---- positives and life-stage notes (P2-13, P3)
  if (num(x.iron_mg) && x.iron_mg >= EXTENDED_LIMITS.ironMg) {
    if (has("anaemia")) {
      out.notes.push({ code: "positive", text: `A source of iron: ${fmt(x.iron_mg)} mg ${per}. Vitamin C in the same meal helps you absorb it.` });
      out.bonus += 3;
    }
    if (has("sickle_cell"))
      out.notes.push({ code: "note", text: `Iron-fortified (${fmt(x.iron_mg)} mg ${per}). People with sickle cell who have regular blood transfusions may need to limit iron: ask your doctor.` });
  }
  if (has("elderly") && num(x.calcium_mg) && x.calcium_mg >= EXTENDED_LIMITS.calciumMg) {
    out.notes.push({ code: "positive", text: `A source of calcium: ${fmt(x.calcium_mg)} mg ${per}.` });
    out.bonus += 2;
  }
  if (has("pregnancy") && num(x.folate_ug) && x.folate_ug >= EXTENDED_LIMITS.folateUg)
    out.notes.push({ code: "positive", text: `Contains folate (${fmt(x.folate_ug)} µg ${per}), which matters in early pregnancy.` });
  if (has("sickle_cell") && p.kind === "drink" && num(p.nutr.sugars_g) && p.nutr.sugars_g > rules.thresholds.drink.sugars_g[0])
    out.notes.push({ code: "note", text: "Sugary drinks don't replace water. With sickle cell disease, plenty of plain water helps prevent a crisis." });
  if (has("infant")) {
    if (["nuts", "snacks", "confectionery"].includes(p.categoryId)) {
      out.concerns.push({ code: "ingredient", text: "Whole nuts, popcorn, hard sweets and crisps are a choking risk for children under 3." });
      out.caution = true;
    }
    if (num(x.added_sugars_g) && x.added_sugars_g > 0)
      out.notes.push({ code: "note", text: `Added sugar: ${fmt(x.added_sugars_g)} g ${per}. Children under 2 shouldn't have added sugar.` });
  }

  // ---- what couldn't be checked, by condition (P2-27)
  for (const [cond, what] of missing) out.incomplete.push(`${CONDITION_TITLES[cond]} check incomplete: no ${joinWords(what)} value on record.`);
  out.notes.push(...summaries(p, needs, rules, opts.scored));
  return out;
}

/** The nutrients each condition is mostly about, for its one-line summary (P2-26). */
const KEY_NUTRIENTS: Partial<Record<ConditionId, readonly NutrientKey[]>> = {
  hypertension: ["salt_g"],
  diabetes: ["sugars_g"],
  prediabetes: ["sugars_g"],
  diabetes_t1: ["sugars_g"],
  weight: ["energy_kcal", "sugars_g", "fat_g"],
  cholesterol: ["saturates_g"],
  heart: ["salt_g", "saturates_g"],
  kidney: ["salt_g"],
  fatty_liver: ["sugars_g", "saturates_g"],
  infant: ["sugars_g", "salt_g"],
  elderly: ["salt_g"],
  low_carb: ["sugars_g"],
  gerd: ["fat_g"],
  ibs: ["fat_g"],
  gout: ["sugars_g"],
};
const WORD: Record<NutrientKey, string> = { energy_kcal: "calories", fat_g: "fat", saturates_g: "saturated fat", sugars_g: "sugar", salt_g: "salt" };

/**
 * One line per declared condition that has nutrients of its own, so a profile with diabetes and
 * high blood pressure sees each condition's reasons in the one combined verdict (P2-26). The
 * verdict already uses the strictest limit for each nutrient (weightsFor). Only when there are
 * two or more such conditions: with one, the reasons above already are its reasons.
 */
function summaries(p: Product, needs: HealthNeeds, rules: RulesConfig, scored?: { product: Product; rules: RulesConfig }): Evidence[] {
  const conds = needs.conditions.filter((c) => KEY_NUTRIENTS[c]);
  if (conds.length < 2) return [];
  const sp = scored?.product ?? p;
  const sr = scored?.rules ?? rules;
  const out: Evidence[] = [];
  for (const c of conds) {
    const parts: string[] = [];
    for (const n of KEY_NUTRIENTS[c] ?? []) {
      const v = sp.nutr[n];
      if (!num(v)) {
        parts.push(`no ${WORD[n]} value`);
        continue;
      }
      const [lo, hi] = sr.thresholds[sp.kind][n];
      // A spread rated per portion but over twice the "high" level per 100 g reads "very high"
      // here too, as in its concern (Retest 3 S2).
      const per100 = p.nutr[n];
      const veryHigh = sp !== p && n === "saturates_g" && (c === "cholesterol" || c === "heart") && num(per100) && per100 > 2 * rules.thresholds[p.kind].saturates_g[1];
      // A full-sugar soft drink never reads "sugar medium" (fix list 2026-11-28 P1-1).
      if (n === "sugars_g" && isSugaryDrink(p)) {
        parts.push("sugar high (a sugary drink)");
        continue;
      }
      parts.push(`${WORD[n]} ${veryHigh ? "very high" : v <= lo ? "low" : v > hi ? "high" : "medium"}`);
    }
    if ((c === "diabetes" || c === "prediabetes" || c === "low_carb") && p.kind === "food" && num(p.carbs_g)) {
      const [lo, hi] = CARB_BANDS.food;
      parts.push(`carbohydrate ${p.carbs_g <= lo ? "low" : p.carbs_g > hi ? "high" : "medium"}`);
    }
    out.push({ code: "note", text: `${CONDITION_TITLES[c]}: ${parts.join(", ")}.` });
  }
  return out;
}

function joinWords(ws: string[]): string {
  return ws.length <= 1 ? (ws[0] ?? "") : `${ws.slice(0, -1).join(", ")} or ${ws[ws.length - 1]}`;
}
