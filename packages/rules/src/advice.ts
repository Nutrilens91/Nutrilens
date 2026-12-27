import { band, hasValue, NUTRIENT_LABEL, unitFor, weightsFor } from "./assess";
import { DEFAULT_RULES } from "./config";
import { CONDITION_NAMES } from "./names";
import { PORTION_THRESHOLDS, portionFor } from "./portion";
import type { ConditionId, HealthNeeds, NutrientKey, Product, RulesConfig, SensitivityId } from "./types";

export { CONDITION_NAMES };

/**
 * Shopping advice per health need: what to look for on a label instead. Product information,
 * not medical advice; every tip needs dietitian sign-off before launch (like the lexicons).
 *
 * Daily limits are WHO's (healthy diet fact sheet): salt under 5 g, free sugars under 10% of
 * energy (about 50 g on 2,000 kcal), saturated fat under 10% of energy. Allergen tips follow
 * EU/UK labelling (allergens are emphasised in the ingredients list; "may contain" is voluntary).
 */

export interface Advice {
  id: ConditionId | SensitivityId;
  title: string;
  tips: readonly string[];
}

export const SENSITIVITY_NAMES: Record<SensitivityId, string> = {
  fish: "fish",
  crustaceans: "crustaceans",
  molluscs: "molluscs",
  peanut: "peanut",
  tree_nuts: "tree nuts",
  milk: "milk",
  egg: "egg",
  gluten: "gluten",
  soy: "soy",
  sesame: "sesame",
  mustard: "mustard",
  celery: "celery",
  lupin: "lupin",
  sulphites: "sulphites",
  maize: "maize (corn)",
  phenylalanine: "PKU (aspartame)",
  water: "water (aquagenic urticaria)",
  lactose: "lactose",
  fructose: "fructose",
  msg: "MSG",
  caffeine: "caffeine",
};

const ALLERGY_BASICS = "Read the whole ingredients list every time: recipes change, and allergens are usually printed in bold.";

export const ADVICE: Readonly<Record<ConditionId | SensitivityId, { title: string; tips: readonly string[] }>> = {
  hypertension: {
    title: "High blood pressure",
    tips: [
      "Aim for under 5 g of salt a day in total (about one teaspoon), from all foods.",
      "On a label, 0.3 g salt or less per 100 g is low; over 1.5 g is high.",
      "Stock cubes, instant noodle seasoning, processed meat and salted snacks are often the biggest sources.",
      "If a label gives only sodium, multiply by 2.5 to get salt.",
    ],
  },
  diabetes: {
    title: "Type 2 diabetes",
    tips: [
      "Keep free sugars under about 50 g a day; less is better.",
      "Count carbohydrate, not only sugar: starchy foods (noodles, bread, semolina, rice) raise blood sugar too. Check “Carbohydrate” on the label and the portion you eat.",
      "On a label, 5 g sugar or less per 100 g is low; over 22.5 g is high. For drinks, look for 2.5 g per 100 ml or less.",
      "Sweetened malt drinks, juices and soft drinks raise blood sugar fast: water or unsweetened drinks are better swaps.",
      "Wholegrain options (wholewheat, oats, brown rice) usually raise blood sugar more slowly than refined ones.",
    ],
  },
  weight: {
    title: "Weight loss",
    tips: [
      "Compare calories per 100 g between similar products, then check the pack size you'll actually eat.",
      "Lower-fat and lower-sugar versions usually have fewer calories, but check: some add sugar to replace fat.",
      "Sugary drinks add calories without filling you up.",
    ],
  },
  cholesterol: {
    title: "High cholesterol",
    tips: [
      "Keep saturated fat under 10% of your daily energy (about 20 g on 2,000 kcal).",
      "On a label, 1.5 g saturated fat or less per 100 g is low; over 5 g is high.",
      "Palm kernel oil, coconut oil, butter, ghee and fatty meats are high in saturated fat. Avoid anything with “partially hydrogenated” oil (trans fat).",
      "Oats, beans and other high-fibre foods can help lower cholesterol.",
    ],
  },
  heart: {
    title: "Heart disease",
    tips: [
      "Watch salt (under 5 g a day) and saturated fat (under about 20 g a day) together.",
      "Avoid “partially hydrogenated” oils: they are trans fats.",
      "Choose products in the green band for salt and saturated fat where you can.",
    ],
  },
  kidney: {
    title: "Kidney disease",
    tips: [
      "Salt matters most: look for 0.3 g or less per 100 g.",
      "Many “low salt” products use potassium chloride instead. Ask your doctor or dietitian whether you need to limit potassium.",
      "NutriLens flags phosphate additives and potassium salts in the ingredients, but labels rarely give potassium or phosphorus amounts; your renal dietitian's advice comes first.",
    ],
  },
  fatty_liver: {
    title: "Fatty liver",
    tips: [
      "Cut down on added sugar, especially sugary drinks and anything with fructose or glucose-fructose syrup.",
      "Choose lower saturated fat options and watch the calories per portion.",
      "Avoid alcohol unless your doctor says otherwise.",
    ],
  },
  prediabetes: {
    title: "Prediabetes",
    tips: [
      "Swap sugary drinks for water: it is the single biggest change for most people.",
      "Choose wholegrain and higher-fibre options; watch portions of noodles, bread, rice and swallow.",
      "On a label, 5 g sugar or less per 100 g is low; for drinks 2.5 g per 100 ml.",
    ],
  },
  diabetes_t1: {
    title: "Type 1 diabetes",
    tips: [
      "Use “Carbohydrate” on the label, per serving, to work out your insulin dose. NutriLens shows it per serving where it can.",
      "Fibre slows how fast carbohydrate is absorbed; some people count net carbs (carbohydrate minus fibre). Follow your care team's method.",
      "Keep a fast-acting sugar (glucose tablets, a sugary drink) for lows.",
    ],
  },
  pregnancy: {
    title: "Pregnancy",
    tips: [
      "No alcohol: no amount is known to be safe.",
      "Keep caffeine under 200 mg a day (about two cups of instant coffee, or four cans of cola).",
      "Avoid liver and liver products (too much vitamin A), unpasteurised milk and soft cheeses (listeria), and shark, swordfish and marlin (mercury).",
      "Take folic acid as your clinic advises; fortified foods help but don't replace it.",
    ],
  },
  breastfeeding: {
    title: "Breastfeeding",
    tips: [
      "Alcohol passes into breast milk: avoid it, or wait at least 2 hours per drink before feeding.",
      "Keep caffeine moderate (under about 200–300 mg a day).",
      "Drink plenty of water.",
    ],
  },
  infant: {
    title: "Babies and toddlers (under 3)",
    tips: [
      "No honey before 1 year. No added salt or sugar before 2 years.",
      "Under 6 months: breast milk or a NAFDAC-registered infant formula only. Follow-on and growing-up milks aren't for young babies.",
      "Whole nuts, popcorn, hard sweets and whole grapes are choking risks under 3.",
      "NutriLens rates baby food by stricter limits on sugar and salt. It doesn't rate infant formula: ask a health worker. Always read the age on the pack.",
    ],
  },
  sickle_cell: {
    title: "Sickle cell disease",
    tips: [
      "Drink plenty of plain water every day: dehydration can trigger a crisis. Sugary, caffeinated and alcoholic drinks don't replace it.",
      "Folate-rich foods help; ask your doctor before taking iron if you have regular transfusions.",
      "These checks were drafted from general guidance and need your haematologist's advice on top.",
    ],
  },
  g6pd: {
    title: "G6PD deficiency",
    tips: [
      "Avoid fava (broad) beans in any form. Tonic water contains quinine, another trigger.",
      "Your doctor's list of trigger foods and medicines comes first; NutriLens checks ingredient names only.",
    ],
  },
  ulcer: {
    title: "Peptic ulcer",
    tips: [
      "Caffeine, alcohol and hot pepper often make ulcer pain worse; notice which ones affect you.",
      "Smaller, regular meals can be easier than large ones.",
      "Some pain medicines (NSAIDs) cause ulcers: ask your doctor before taking them.",
    ],
  },
  gerd: {
    title: "Acid reflux (GERD)",
    tips: [
      "Common triggers: fizzy drinks, coffee, chocolate, mint, spicy food, citrus and fatty food.",
      "Eat smaller meals and don't lie down for 2–3 hours after eating.",
    ],
  },
  gout: {
    title: "Gout",
    tips: [
      "Beer and malt drinks, sugary drinks with fructose, organ meats (liver, kidney, shaki), sardines and crayfish are high in purines or raise uric acid.",
      "Water helps your kidneys clear uric acid.",
    ],
  },
  ibs: {
    title: "Irritable bowel syndrome",
    tips: [
      "Sugar-free sweets and gum often contain sorbitol or other polyols, a common trigger.",
      "Fructose syrups, onion, garlic and lactose are high-FODMAP; many people tolerate small amounts.",
      "A dietitian can guide a low-FODMAP trial.",
    ],
  },
  anaemia: {
    title: "Anaemia",
    tips: [
      "Look for iron-fortified foods; vitamin C in the same meal helps absorption.",
      "Drink tea and coffee between meals, not with them: they reduce iron absorption.",
    ],
  },
  elderly: {
    title: "Older adults",
    tips: [
      "Salt matters more with age: look for 0.3 g or less per 100 g.",
      "Protein, fibre and calcium help keep muscles, bowels and bones healthy.",
      "NutriLens can't judge texture: choose soft foods if chewing or swallowing is hard.",
    ],
  },
  halal: {
    title: "Halal",
    tips: [
      "Pork, lard, gelatine (E441) unless marked halal, alcohol and carmine (E120) aren't halal.",
      "Animal rennet in cheese is halal only from a halal-slaughtered animal.",
      "A halal certification mark on the pack is the surest sign.",
    ],
  },
  vegetarian: {
    title: "Vegetarian",
    tips: [
      "Watch for crayfish and fish in seasonings, gelatine in sweets and yoghurt, and animal rennet in cheese.",
      "“Chicken flavour” may or may not contain chicken: check the pack.",
    ],
  },
  vegan: {
    title: "Vegan",
    tips: [
      "As well as meat and fish: milk (whey, casein, lactose), egg, honey, gelatine, shellac (E904) and carmine (E120).",
      "Vitamin D3 is usually from lanolin (sheep's wool); D2 is plant-based.",
    ],
  },
  low_carb: {
    title: "Low carb or keto",
    tips: [
      "Check “Carbohydrate” per serving, not only sugar.",
      "Noodles, bread, rice, semolina and swallow are very high in carbohydrate.",
    ],
  },
  fish: { title: "Fish allergy", tips: [ALLERGY_BASICS, "Watch for fish in stock cubes, seasonings, Worcestershire sauce and omega-3 products.", "Local names include stockfish (okporoko), titus, panla and bonga."] },
  crustaceans: { title: "Crustacean allergy", tips: [ALLERGY_BASICS, "Ground crayfish (ede) is common in soups and seasonings."] },
  molluscs: { title: "Mollusc allergy", tips: [ALLERGY_BASICS, "Periwinkle and snail (igbin) are molluscs; oyster sauce is too."] },
  peanut: { title: "Peanut allergy", tips: [ALLERGY_BASICS, "Groundnut, arachis oil and kuli-kuli are all peanut.", "Treat “may contain nuts” as a real risk."] },
  tree_nuts: { title: "Tree nut allergy", tips: [ALLERGY_BASICS, "Praline, marzipan, nougat and gianduja contain nuts. Coconut, tiger nut, kola nut and nutmeg are not tree nuts."] },
  milk: { title: "Milk allergy", tips: [ALLERGY_BASICS, "Whey, casein, caseinate, milk solids, butter, ghee and wara are all milk.", "“Lactose-free” milk still contains milk protein."] },
  egg: { title: "Egg allergy", tips: [ALLERGY_BASICS, "Albumen, ovalbumin, lysozyme (E1105), mayonnaise and meringue contain egg."] },
  gluten: { title: "Coeliac disease / gluten", tips: [ALLERGY_BASICS, "Wheat, barley, rye, semolina, malt and couscous contain gluten.", "Oats are often contaminated: choose ones labelled gluten-free."] },
  soy: { title: "Soy allergy", tips: [ALLERGY_BASICS, "Lecithin (E322) is often from soy unless it says sunflower lecithin. Awara is tofu."] },
  sesame: { title: "Sesame allergy", tips: [ALLERGY_BASICS, "Beniseed, tahini, halva and hummus contain sesame."] },
  mustard: { title: "Mustard allergy", tips: [ALLERGY_BASICS, "Mustard turns up in dressings, sauces, mayonnaise-style spreads and curry powder."] },
  celery: { title: "Celery allergy", tips: [ALLERGY_BASICS, "Celery and celeriac are common in stock cubes, bouillon and soup mixes."] },
  lupin: { title: "Lupin allergy", tips: [ALLERGY_BASICS, "Lupin flour is used in some breads, pastries and gluten-free products. People allergic to peanut are more likely to react to lupin."] },
  sulphites: { title: "Sulphite sensitivity", tips: [ALLERGY_BASICS, "Look for sulphur dioxide and E220–E228. Dried fruit, wine, some juices and vinegars often contain sulphites.", "Sulphites can trigger asthma attacks: take reactions seriously."] },
  maize: { title: "Maize (corn) allergy", tips: [ALLERGY_BASICS, "Pap (ogi, akamu), custard powder, cornflour and corn syrup are usually maize.", "Glucose syrup, dextrose, maltodextrin and “starch” may come from maize: check with the maker."] },
  phenylalanine: { title: "Phenylketonuria (PKU)", tips: ["Avoid aspartame (E951) and aspartame-acesulfame (E962). Labels must say “contains a source of phenylalanine”.", "Diet and “zero sugar” drinks, chewing gum and sugar-free sweets often contain aspartame.", "Follow your metabolic dietitian's protein plan: NutriLens doesn't count phenylalanine from protein."] },
  water: {
    title: "Water sensitivity (aquagenic urticaria)",
    tips: [
      "NutriLens won't recommend bottled or sachet water to you; other drinks are assessed as usual.",
      "Most people with aquagenic urticaria react to water on the skin and can drink it; if drinking makes your mouth or throat swell, get medical advice urgently.",
      "Ask your doctor how you should stay hydrated: everyone needs fluids every day.",
    ],
  },
  lactose: { title: "Lactose intolerance", tips: ["Lactose-free milk and hard cheeses are often tolerated; small amounts may be fine for you.", "Milk powder, whey and milk solids contain lactose; coconut, soy and tiger nut milks don't."] },
  fructose: { title: "Fructose intolerance", tips: ["Watch for fructose, glucose-fructose syrup, honey, agave, sorbitol (E420) and fruit juice concentrate.", "Hereditary fructose intolerance is serious: follow your doctor's advice strictly."] },
  msg: { title: "MSG sensitivity", tips: ["MSG is E621; other glutamates are E620–E625.", "Seasoning cubes, instant noodle sachets, crisps and yeast extract often contain glutamates."] },
  caffeine: { title: "Limiting caffeine", tips: ["Coffee, tea, cola, energy drinks, guarana and kola nut contain caffeine; chocolate has a little.", "In pregnancy, the usual advice is under 200 mg a day: about two cups of instant coffee."] },
};

/** Advice for each of the person's declared needs, conditions first. */
export function adviceFor(needs: HealthNeeds): Advice[] {
  const ids: (ConditionId | SensitivityId)[] = [...needs.conditions, ...needs.sensitivities];
  return ids.filter((id) => ADVICE[id]).map((id) => ({ id, ...ADVICE[id] }));
}

export interface LookFor {
  nutrient: NutrientKey;
  /** e.g. "Salt: look for 0.3 g or less per 100 g (this one has 1.8 g)". */
  text: string;
}

/**
 * What to look for instead of this product, nutrient by nutrient: for each nutrient that
 * matters for these needs (most important first) and isn't already low, the green-band limit.
 */
export function lookFor(product: Product, needs: HealthNeeds, rules: RulesConfig = DEFAULT_RULES): LookFor[] {
  const w = weightsFor(needs, rules);
  const unit = unitFor(product.kind);
  // Foods rated per portion get their target per portion too (Retest 1 P0-09 leftover).
  const portion = portionFor(product);
  if (portion) {
    const f = portion.size / 100;
    return (Object.keys(w) as NutrientKey[])
      .sort((a, b) => (w[b] ?? 0) - (w[a] ?? 0))
      .filter((n) => {
        const v = product.nutr[n];
        return hasValue(v) && v * f > PORTION_THRESHOLDS[n][0];
      })
      .map((n) => {
        const [lo] = PORTION_THRESHOLDS[n];
        const u = n === "energy_kcal" ? "kcal" : "g";
        const v = (product.nutr[n] as number) * f;
        return { nutrient: n, text: `${NUTRIENT_LABEL[n]}: look for ${lo} ${u} or less in ${portion.label} (this one has about ${Math.round(v * 100) / 100} ${u}).` };
      });
  }
  return (Object.keys(w) as NutrientKey[])
    .sort((a, b) => (w[b] ?? 0) - (w[a] ?? 0))
    .filter((n) => {
      const b = band(product.nutr[n], product.kind, n, rules);
      return b === "amber" || b === "red";
    })
    .map((n) => {
      const [lo] = rules.thresholds[product.kind][n];
      const u = n === "energy_kcal" ? "kcal" : "g";
      const v = product.nutr[n];
      return {
        nutrient: n,
        text: `${NUTRIENT_LABEL[n]}: look for ${lo} ${u} or less per 100 ${unit}${hasValue(v) ? ` (this one has ${v} ${u})` : ""}.`,
      };
    });
}
