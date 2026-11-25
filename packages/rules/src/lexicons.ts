import type { Lexicon, SensitivityId } from "./types";

/**
 * Allergen and intolerance word lists (rules §3.5, loopholes H2 and H5).
 *
 * - `terms`: a match means the ingredient IS the allergen → Not suitable (allergy) or Caution (intolerance).
 * - `possible`: ingredients that are *sometimes* made from the allergen (lecithin, E322, oats…) → Caution.
 * - `exclusions`: phrases removed before matching ("coconut milk" never matches "milk").
 * - E-numbers are written "e322"; labels' "E 322", "E-322" and "E322" all normalise to that.
 *
 * Words marked (local) are Nigerian-language names and must be confirmed by native speakers
 * before launch. The whole list needs dietitian sign-off (launch gate).
 */

/**
 * Called "nut" but neither a peanut nor a tree nut: tiger nut is a tuber, kola nut
 * a seed, shea nut a seed fat. Removed before the bare "nut" (a possible peanut or tree nut) is
 * looked for. Matching also catches plurals and joined or hyphenated forms ("tiger-nuts").
 */
const NOT_NUTS = ["tiger nut", "kola nut", "cola nut", "shea nut"] as const;

export const LEXICONS: Readonly<Record<SensitivityId, Lexicon>> = {
  fish: {
    label: "a fish allergy",
    noun: "fish",
    kind: "allergy",
    terms: [
      "fish", "anchovy", "anchovies", "sardine", "pilchard", "mackerel", "tuna", "catfish", "tilapia", "cod", "hake",
      "salmon", "herring", "stockfish", "croaker", "bonga",
      "titus", "okporoko", "panla", "eja", "azu", "kifi", "shawa", // (local)
      "fish*", "*fish", "anchovy*", "sardine*", "tuna*",
    ],
    possible: ["worcestershire sauce", "omega-3", "omega 3"],
    // Not fish (crustaceans and molluscs have their own lists).
    exclusions: ["crayfish", "shellfish", "cuttlefish", "starfish", "jellyfish"],
  },
  crustaceans: {
    label: "a crustacean allergy",
    noun: "crustaceans",
    kind: "allergy",
    terms: [
      "crustacean", "crayfish", "shrimp", "prawn", "crab", "lobster", "krill", "langoustine", "scampi", "shellfish",
      "ede", "oporo", // (local)
      "shrimp*", "*shrimp", "prawn*", "*prawn", "crab*", "crayfish*", "lobster*", "shellfish*",
    ],
    possible: ["seafood"],
    exclusions: ["crab apple"],
  },
  molluscs: {
    label: "a mollusc allergy",
    noun: "molluscs",
    kind: "allergy",
    terms: [
      "mollusc", "mollusk", "periwinkle", "oyster", "mussel", "clam", "scallop", "abalone", "squid", "cuttlefish",
      "octopus", "snail", "whelk", "shellfish",
      "igbin", "isam", // (local)
      "oyster*", "mussel*", "squid*", "clam*", "shellfish*",
    ],
    possible: ["seafood"],
    exclusions: [],
  },
  peanut: {
    label: "a peanut allergy",
    noun: "peanut",
    kind: "allergy",
    terms: [
      "peanut", "groundnut", "arachis", "monkey nut",
      "kuli-kuli", "kulikuli", "ahuekere", "gyada", "epa", // (local)
      "peanut*", "groundnut*",
    ],
    possible: ["mixed nuts", "nut", "nut oil"],
    exclusions: [
      // "epa" is also the fish-oil fatty acid (EPA), usually printed next to DHA.
      "epa, dha", "epa and dha", "epa & dha", "epa dha", "dha, epa", "dha and epa", "dha & epa", "dha epa", "omega-3 epa", "omega 3 epa",
      // Not nuts at all, so "nut" in them isn't a possible peanut (audit L: tiger nut drinks, kola nut).
      ...NOT_NUTS,
    ],
  },
  tree_nuts: {
    label: "a tree nut allergy",
    noun: "tree nuts",
    kind: "allergy",
    terms: [
      "almond", "cashew", "hazelnut", "filbert", "walnut", "pecan", "pistachio", "macadamia", "queensland nut",
      "brazil nut", "pine nut", "praline", "marzipan", "frangipane", "gianduja", "mixed nuts",
      // "Contains: tree nuts", and how an allergy statement's bare "nuts" is read (assess.ts).
      "tree nut",
      "almond*", "cashew*", "hazelnut*", "walnut*", "pecan*", "pistachio*", "macadamia*",
    ],
    possible: ["nut", "nougat", "nut oil"],
    exclusions: ["nutmeg", "butternut", "doughnut", "coconut", ...NOT_NUTS],
  },
  milk: {
    label: "a milk allergy",
    noun: "milk",
    kind: "allergy",
    terms: [
      "milk solids", "milk powder", "skimmed milk", "buttermilk", "milk", "milk protein", "milk fat", "dairy",
      "whey", "casein", "caseinate", "lactalbumin", "lactoglobulin", "lactose", "cream", "butter", "cheese",
      "curd", "kefir", "paneer", "yoghurt", "yogurt", "ghee",
      "wara", "nono", // (local)
      "milk*", "*milk", "whey*", "casein*", "cheese*", "*cheese", "butter*", "*butter", "yoghurt*", "yogurt*",
    ],
    // Nigerian custard powder is usually cornflour and flavouring, so custard is "possible", not certain.
    possible: ["creamer", "custard", "e966"],
    // Lactose-free milk is still milk protein, so it is NOT excluded for a milk allergy.
    exclusions: [
      "coconut milk", "coconut cream", "cocoa butter", "soy milk", "soya milk", "almond milk", "oat milk", "rice milk",
      "tiger nut milk", "peanut butter", "shea butter", "cream of tartar", "non-dairy", "dairy-free", "dairy free",
      "bean curd", "soy curd", "soya curd", "cream cracker", "cream crackers", "butternut", "butter bean", "butter beans",
      "coconut butter", "nut butter", "almond butter", "cashew butter", "milk thistle",
    ],
  },
  egg: {
    label: "an egg allergy",
    noun: "egg",
    kind: "allergy",
    terms: [
      "egg", "albumen", "albumin", "ovalbumin", "ovomucoid", "ovovitellin", "livetin", "lysozyme", "e1105",
      "mayonnaise", "meringue",
      "egg*", "*egg",
    ],
    possible: ["egg glaze"],
    exclusions: ["egg plant", "eggplant"],
  },
  gluten: {
    label: "coeliac disease or a gluten allergy",
    noun: "gluten-containing grain",
    kind: "allergy",
    terms: [
      "gluten", "wheat", "barley", "rye", "spelt", "kamut", "khorasan", "triticale", "einkorn", "emmer", "farro",
      "semolina", "durum", "malt", "malted barley", "couscous", "bulgur", "seitan", "breadcrumbs", "rusk",
      "wheat*", "*wheat", "barley*", "*barley", "semolina*",
    ],
    // "oat*" (oatmeal, oatflakes) but not "*oat": goat milk isn't oats.
    // Plain "flour", noodles, pasta and bread are usually wheat on Nigerian labels but don't
    // say so (audit C3): Caution, unless the flour is named as a gluten-free one (exclusions).
    possible: [
      "oat", "oats", "oat*", "modified starch", "dextrin", "bran", "flour", "noodle", "noodles", "pasta", "spaghetti",
      "macaroni", "vermicelli", "bread", "bread crumbs",
    ],
    exclusions: [
      "gluten-free", "gluten free", "buckwheat flour", "buckwheat", "gluten-free oats", "gluten free oats", "gluten-free flour",
      "gluten free flour", "teff flour", "quinoa flour", "amaranth flour", "acha flour", "fonio flour",
      "rice flour", "cassava flour", "corn flour", "cornflour", "maize flour", "plantain flour", "yam flour", "soy flour",
      "soya flour", "potato flour", "tapioca flour", "chickpea flour", "gram flour", "coconut flour", "almond flour",
      "sorghum flour", "millet flour", "tiger nut flour", "bean flour", "unripe plantain flour", "rice noodles",
      "rice vermicelli", "glass noodles", "bean thread noodles", "rice pasta", "rice bread",
    ],
  },
  soy: {
    label: "a soy allergy",
    noun: "soy",
    kind: "allergy",
    terms: [
      "soy", "soya", "soja", "soybean", "tofu", "edamame", "miso", "natto", "tempeh", "shoyu", "tamari", "e426",
      "awara", // (local)
      "soy*", "*soy", "soya*", "*soya",
    ],
    possible: ["lecithin", "e322", "vegetable protein", "textured vegetable protein", "hydrolysed vegetable protein"],
    exclusions: ["sunflower lecithin"],
  },
  sesame: {
    label: "a sesame allergy",
    noun: "sesame",
    kind: "allergy",
    terms: [
      "sesame", "sesamol", "tahini", "tahina", "sim sim", "benniseed", "beniseed", "gingelly", "ridi", // (local)
      "sesame*",
    ],
    possible: ["halva", "halwa", "hummus"],
    exclusions: [],
  },
  // ---- Added in rules 2026.11.4: the rest of the EU/UK 14 allergens, maize and PKU.
  mustard: {
    label: "a mustard allergy",
    noun: "mustard",
    kind: "allergy",
    terms: ["mustard", "mustard seed", "mustard flour", "mustard oil", "mustard powder", "dijon", "mustard*"],
    possible: ["curry powder", "piccalilli"],
    exclusions: [],
  },
  celery: {
    label: "a celery allergy",
    noun: "celery",
    kind: "allergy",
    terms: ["celery", "celeriac", "celery seed", "celery salt", "celery powder", "celery*"],
    // Stock and bouillon cubes often contain celery without saying so on the front.
    possible: ["vegetable stock", "bouillon", "stock cube", "seasoning cube"],
    exclusions: [],
  },
  lupin: {
    label: "a lupin allergy",
    noun: "lupin",
    kind: "allergy",
    terms: ["lupin", "lupine", "lupini", "lupin flour", "lupin protein", "lupin*"],
    possible: [],
    exclusions: [],
  },
  sulphites: {
    label: "a sulphite allergy or sensitivity",
    noun: "sulphites",
    kind: "allergy",
    terms: [
      "sulphite", "sulfite", "sulphur dioxide", "sulfur dioxide", "metabisulphite", "metabisulfite", "bisulphite",
      "bisulfite", "sodium metabisulphite", "potassium metabisulphite",
      "e220", "e221", "e222", "e223", "e224", "e225", "e226", "e227", "e228",
    ],
    possible: ["dried fruit", "wine vinegar", "preservative", "preservatives"],
    exclusions: [],
  },
  maize: {
    label: "a maize (corn) allergy",
    noun: "maize",
    kind: "allergy",
    terms: [
      "maize", "corn", "cornflour", "corn flour", "cornstarch", "corn starch", "corn syrup", "cornmeal", "sweetcorn",
      "popcorn", "polenta", "maize*", "corn*",
    ],
    // Pap (ogi, akamu) and Nigerian custard powder are usually maize; starch syrups often are.
    possible: ["ogi", "akamu", "pap", "custard", "glucose syrup", "dextrose", "maltodextrin", "modified starch", "starch"],
    exclusions: ["peppercorn", "peppercorns", "corned beef", "cornish", "cornet", "cornets", "acorn", "unicorn"],
  },
  phenylalanine: {
    label: "phenylketonuria (PKU)",
    noun: "phenylalanine",
    kind: "allergy",
    terms: ["aspartame", "aspartame-acesulfame", "e951", "e962", "phenylalanine", "source of phenylalanine"],
    possible: ["neotame", "advantame", "e961", "e969", "sweetener", "sweeteners"],
    exclusions: [],
  },
  water: {
    label: "a water allergy (aquagenic urticaria)",
    noun: "water",
    kind: "allergy",
    // Only used for water products (see assess.ts); never matched against other foods.
    terms: ["water"],
    possible: [],
    exclusions: [],
  },
  lactose: {
    label: "lactose intolerance",
    noun: "milk",
    kind: "intolerance",
    terms: [
      "milk solids", "milk powder", "skimmed milk", "buttermilk", "milk", "milk sugar", "whey", "lactose",
      "cream", "butter", "cheese", "curd", "yoghurt", "yogurt",
      "wara", "nono", // (local)
      "milk*", "*milk", "whey*", "cheese*", "*cheese", "butter*", "*butter", "yoghurt*", "yogurt*",
    ],
    possible: ["creamer", "custard"],
    exclusions: [
      "lactose-free milk", "lactose free milk", "lactose-free", "lactose free", "coconut milk", "coconut cream",
      "cocoa butter", "soy milk", "soya milk", "almond milk", "oat milk", "rice milk", "tiger nut milk",
      "peanut butter", "shea butter", "cream of tartar", "bean curd", "soy curd", "soya curd", "non-dairy",
      "dairy-free", "dairy free", "cream cracker", "cream crackers", "butternut", "butter bean", "butter beans",
      "coconut butter", "nut butter", "almond butter", "cashew butter", "milk thistle",
    ],
  },
  fructose: {
    label: "fructose intolerance",
    noun: "fructose",
    kind: "intolerance",
    terms: [
      "fructose", "crystalline fructose", "fructose syrup", "high fructose corn syrup", "glucose-fructose syrup",
      "fructose-glucose syrup", "invert sugar", "invert syrup", "honey", "agave", "agave syrup", "sorbitol", "e420",
      "fruit juice concentrate", "apple juice concentrate",
    ],
    possible: ["fruit juice", "dried fruit", "date syrup", "fruit puree", "inulin", "chicory root", "fructooligosaccharides", "mannitol", "e421"],
    exclusions: [],
  },
  msg: {
    label: "a sensitivity to MSG (glutamates)",
    noun: "glutamate",
    kind: "intolerance",
    terms: ["monosodium glutamate", "msg", "glutamate", "glutamic acid", "e620", "e621", "e622", "e623", "e624", "e625"],
    possible: [
      "flavour enhancer", "flavor enhancer", "flavour enhancers", "yeast extract", "autolysed yeast", "hydrolysed vegetable protein",
      "hydrolyzed vegetable protein", "stock cube", "seasoning cube", "bouillon", "e627", "e631", "e635",
    ],
    exclusions: [],
  },
  caffeine: {
    label: "a caffeine sensitivity (or advice to limit caffeine)",
    noun: "caffeine",
    kind: "intolerance",
    terms: ["caffeine", "coffee", "guarana", "kola nut", "cola nut", "green tea extract", "yerba mate", "coffee*", "guarana*"],
    possible: ["cocoa", "chocolate", "tea", "black tea", "green tea", "cola", "energy drink"],
    // Longer phrases first: each exclusion is removed in order.
    exclusions: ["decaffeinated coffee", "decaf coffee", "decaffeinated tea", "decaffeinated", "decaf", "caffeine-free", "caffeine free"],
  },
};
