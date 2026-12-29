/**
 * Catalogue editor input (A3): parsing, label normalisation and the four-eyes decision (A2).
 * Pure, unit-tested; used by the admin form and the CSV import.
 */
import {
  band,
  completenessOf,
  normaliseLabel,
  normalize,
  NUTRIENTS,
  parseBarcode,
  parseIngredients,
  type LabelBasis,
  type NormalisedLabel,
  type Nutrients,
  type ProductKind,
  type RulesConfig,
  type ExtraNutrients,
  DEFAULT_RULES,
  isNafdacNumber,
} from "@nutrilens/rules";

export const LABEL_FIELDS = ["energyKcal", "energyKj", "fat", "saturates", "sugars", "salt", "sodium", "carbs", "protein", "fibre"] as const;
export type LabelField = (typeof LABEL_FIELDS)[number];

/**
 * The rest of the Nigerian label (fix plan P2-03…P2-13), entered as printed, on the same basis
 * as the main panel. Stored raw in the version's label under "x." keys so the editor shows
 * them again as typed, and per 100 g/ml in the version's `extra`.
 */
export const EXTRA_FIELDS = [
  ["transFat", "trans_fat_g", "Trans fat (g)"],
  ["cholesterol", "cholesterol_mg", "Cholesterol (mg)"],
  ["addedSugars", "added_sugars_g", "Added sugar (g)"],
  ["potassium", "potassium_mg", "Potassium (mg)"],
  ["phosphorus", "phosphorus_mg", "Phosphorus (mg)"],
  ["caffeine", "caffeine_mg", "Caffeine (mg)"],
  ["alcohol", "alcohol_abv", "Alcohol (% ABV)"],
  ["iron", "iron_mg", "Iron (mg)"],
  ["calcium", "calcium_mg", "Calcium (mg)"],
  ["folate", "folate_ug", "Folate (µg)"],
] as const;
export type ExtraField = (typeof EXTRA_FIELDS)[number][0];

/** Facts about the product (fix plan P2-15…P2-17, P0-08), kept on the product row. */
export interface ProductFactsInput {
  nafdac: string | null;
  manufacturer: string | null;
  madeIn: string | null;
  /** What the product is, in a sentence: shown to shoppers as "What it is". */
  description: string | null;
  certifications: string[];
  allergensReviewed: boolean;
  /** A reviewer confirmed it is the product sold in Nigeria, Nigerian recipe (Retest 1 N4). */
  originConfirmed: boolean;
}

const CERTS = new Set(["halal", "kosher", "vegan", "vegetarian", "organic", "gluten-free", "fairtrade", "son certified"]);

export interface ProductInput {
  barcode: string | null;
  name: string;
  brand: string;
  categoryId: string;
  kind: ProductKind;
  packSize: number | null;
  ingredientsText: string;
  mayContain: string;
  basis: LabelBasis;
  servingSize: number | null;
  label: Record<LabelField, number | null>;
  /** The rest of the label, as printed (same basis as `label`). */
  extra?: Partial<Record<ExtraField, number | null>>;
  /** Product facts; undefined leaves the product's facts as they are. */
  facts?: ProductFactsInput;
  /** Publishing this version marks the product Verified (needs a second reviewer). */
  verify: boolean;
}

export type ParseResult = { ok: true; value: ProductInput } | { ok: false; errors: string[] };

const clean = (v: string | undefined, max: number) => (v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

function number(v: string | undefined): number | null | "bad" {
  const t = (v ?? "").trim().replace(",", ".");
  if (!t) return null;
  if (!/^\d+(\.\d+)?$/.test(t)) return "bad";
  const n = Number(t);
  return Number.isFinite(n) && n <= 100_000 ? n : "bad";
}

const LABEL_NAMES: Record<LabelField, string> = {
  energyKcal: "Energy (kcal)",
  energyKj: "Energy (kJ)",
  fat: "Fat",
  saturates: "Saturated fat",
  sugars: "Sugars",
  salt: "Salt",
  sodium: "Sodium",
  carbs: "Carbohydrate",
  protein: "Protein",
  fibre: "Fibre",
};

/**
 * `allowUncategorised`: submitters may answer "not sure" for the category; a reviewer must
 * set it before the product can be published (D7).
 */
export function parseProductInput(f: Record<string, string | undefined>, opts: { allowUncategorised?: boolean } = {}): ParseResult {
  const errors: string[] = [];
  const name = clean(f.name, 200);
  const brand = clean(f.brand, 120);
  const categoryId = clean(f.categoryId, 60) || (opts.allowUncategorised ? "uncategorised" : "");
  const kind = f.kind === "drink" ? "drink" : f.kind === "food" ? "food" : null;
  const basis = (["100g", "100ml", "serving"] as const).find((b) => b === f.basis) ?? null;
  if (!name) errors.push("Name is required.");
  if (!brand) errors.push("Brand is required.");
  if (!/^[a-z0-9-]{2,60}$/.test(categoryId) || (categoryId === "uncategorised" && !opts.allowUncategorised))
    errors.push("Choose a category (D7: it's required and reviewed).");
  if (!kind) errors.push("Choose food or drink.");
  if (!basis) errors.push("Choose what the label's values are per.");

  let barcode: string | null = null;
  if (clean(f.barcode, 40)) {
    const b = parseBarcode(clean(f.barcode, 40));
    if (b.ok) barcode = b.gtin;
    else errors.push("The barcode isn't valid (check the digits).");
  }

  const packSize = number(f.packSize);
  if (packSize === "bad" || packSize === 0) errors.push("Pack size must be a positive number.");
  const servingSize = number(f.servingSize);
  if (servingSize === "bad") errors.push("Serving size must be a number.");
  if (basis === "serving" && (servingSize === null || servingSize === "bad" || servingSize <= 0))
    errors.push("Values are per serving, so the serving size is required (H13).");

  const label = {} as Record<LabelField, number | null>;
  for (const k of LABEL_FIELDS) {
    const v = number(f[k]);
    if (v === "bad") errors.push(`${LABEL_NAMES[k]} must be a number (use a dot for decimals).`);
    label[k] = v === "bad" ? null : v;
  }

  const extra: Partial<Record<ExtraField, number | null>> = {};
  for (const [k, , label] of EXTRA_FIELDS) {
    const v = number(f[k]);
    if (v === "bad") errors.push(`${label} must be a number (use a dot for decimals).`);
    else extra[k] = v;
  }
  let facts: ProductFactsInput | undefined;
  if (f.factsShown === "yes") {
    const nafdac = clean(f.nafdac, 20).toUpperCase().replace(/\s+/g, "");
    if (nafdac && !isNafdacNumber(nafdac)) errors.push("The NAFDAC number doesn't look right (e.g. A1-1234 or 01-1234L).");
    const certifications = clean(f.certifications, 200)
      .toLowerCase()
      .split(",")
      .map((c) => c.trim())
      .filter((c) => CERTS.has(c));
    facts = {
      nafdac: nafdac || null,
      manufacturer: clean(f.manufacturer, 200) || null,
      madeIn: clean(f.madeIn, 80) || null,
      description: clean(f.description, 300) || null,
      certifications: [...new Set(certifications)],
      allergensReviewed: f.allergensReviewed === "yes",
      originConfirmed: f.originConfirmed === "yes",
    };
  }

  if (errors.length || !kind || !basis) return { ok: false, errors };
  return {
    ok: true,
    value: {
      barcode,
      name,
      brand,
      categoryId,
      kind,
      packSize: packSize === "bad" ? null : packSize,
      ingredientsText: clean(f.ingredientsText, 4000),
      mayContain: clean(f.mayContain, 400),
      basis,
      servingSize: servingSize === "bad" ? null : servingSize,
      label,
      extra,
      ...(facts ? { facts } : {}),
      verify: f.verify === "yes" || f.verify === "on" || f.verify === "true",
    },
  };
}

/** The extra values keyed as the rules engine wants them. */
export function extraFor(v: Pick<ProductInput, "extra">): ExtraNutrients {
  const out: ExtraNutrients = {};
  for (const [k, key] of EXTRA_FIELDS) {
    const x = v.extra?.[k];
    if (typeof x === "number") out[key] = x;
  }
  return out;
}

/** Raw extra values for the version's label jsonb ("x.transFat"). */
export function extraLabel(v: Pick<ProductInput, "extra">): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [k] of EXTRA_FIELDS) if (typeof v.extra?.[k] === "number") out[`x.${k}`] = v.extra[k] ?? null;
  return out;
}

/** Editor defaults for the product-row facts. */
export function factFields(p: {
  nafdac: string | null;
  manufacturer: string | null;
  madeIn: string | null;
  description?: string | null;
  certifications: string[];
  allergensReviewed: boolean;
  originConfirmed?: boolean;
}): Record<string, string> {
  return {
    factsShown: "yes",
    nafdac: p.nafdac ?? "",
    manufacturer: p.manufacturer ?? "",
    madeIn: p.madeIn ?? "",
    description: p.description ?? "",
    certifications: p.certifications.join(", "),
    allergensReviewed: p.allergensReviewed ? "yes" : "",
    originConfirmed: p.originConfirmed ? "yes" : "",
  };
}

export interface Prepared {
  normalised: NormalisedLabel;
  completeness: number;
  ingredients: string[];
}

export function prepare(v: ProductInput): Prepared {
  const normalised = normaliseLabel({ kind: v.kind, basis: v.basis, servingSize: v.servingSize, ...v.label, extra: extraFor(v) });
  const ingredients = v.ingredientsText ? parseIngredients(v.ingredientsText).items.map((i) => i.text) : [];
  const completeness = completenessOf({
    name: v.name,
    brand: v.brand,
    packSize: v.packSize,
    ingredients,
    nutr: normalised.nutr,
    categoryId: v.categoryId,
  });
  return { normalised, completeness, ingredients };
}

/** The live version's values, as far as the four-eyes rule needs them. */
export interface LiveValues {
  kind: ProductKind;
  ingredientsText: string;
  mayContain: string;
  nutr: Nutrients;
  categoryId: string;
}

/**
 * Four-eyes rule (A2): a second reviewer must approve a change to allergens or ingredients
 * ("may contain" included), a nutrient value that moves a band, the food/drink kind, the
 * category (it decides alternatives, D7), and anything that makes the product Verified.
 * Returns the reasons; empty means the change can go live straight away.
 */
export function secondReviewReasons(
  live: LiveValues | null,
  next: ProductInput,
  nextNutr: Nutrients,
  currentlyVerified: boolean,
  rules: RulesConfig = DEFAULT_RULES,
): string[] {
  if (!live) return ["New product"];
  const reasons: string[] = [];
  if (next.verify && !currentlyVerified) reasons.push("Marks the product as verified");
  if (normalize(live.ingredientsText) !== normalize(next.ingredientsText)) reasons.push("Ingredients changed");
  if (normalize(live.mayContain) !== normalize(next.mayContain)) reasons.push("\"May contain\" changed");
  if (live.kind !== next.kind) reasons.push("Food/drink changed");
  if (live.categoryId !== next.categoryId) reasons.push("Category changed");
  for (const n of NUTRIENTS) {
    if (band(live.nutr[n], live.kind, n, rules) !== band(nextNutr[n], next.kind, n, rules)) {
      reasons.push(`${n.replace(/_g$|_kcal$/, "").replace("_", " ")} band changed`);
    }
  }
  return reasons;
}

/** Readable id for a new product, e.g. "demo-foods-chicken-noodles-3f9a". */
export function productSlug(brand: string, name: string, rand: string): string {
  const base = normalize(`${brand} ${name}`)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return `${base || "product"}-${rand.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6)}`;
}

/** Form defaults from a stored version (the label as entered, else the normalised values). */
export function fieldsFromVersion(v: {
  name: string;
  brand: string;
  categoryId: string;
  kind: ProductKind;
  packSize: number | null;
  ingredientsText: string;
  mayContain: string;
  labelBasis: LabelBasis;
  servingSize: number | null;
  label: Record<string, number | null>;
  energyKcal: number | null;
  fatG: number | null;
  saturatesG: number | null;
  sugarsG: number | null;
  saltG: number | null;
  carbsG: number | null;
  proteinG: number | null;
  fibreG?: number | null;
}): Record<string, string> {
  const has = Object.values(v.label ?? {}).some((x) => x !== null && x !== undefined);
  const fromNorm: Record<LabelField, number | null> = {
    energyKcal: v.energyKcal,
    energyKj: null,
    fat: v.fatG,
    saturates: v.saturatesG,
    sugars: v.sugarsG,
    salt: v.saltG,
    sodium: null,
    carbs: v.carbsG,
    protein: v.proteinG,
    fibre: v.fibreG ?? null,
  };
  const label = has ? v.label : fromNorm;
  const out: Record<string, string> = {
    name: v.name,
    brand: v.brand,
    categoryId: v.categoryId,
    kind: v.kind,
    packSize: v.packSize?.toString() ?? "",
    ingredientsText: v.ingredientsText,
    mayContain: v.mayContain,
    basis: has ? v.labelBasis : v.kind === "drink" ? "100ml" : "100g",
    servingSize: v.servingSize?.toString() ?? "",
  };
  for (const k of LABEL_FIELDS) out[k] = label[k] === null || label[k] === undefined ? "" : String(label[k]);
  for (const [k] of EXTRA_FIELDS) {
    const x = v.label?.[`x.${k}`];
    out[k] = x === null || x === undefined ? "" : String(x);
  }
  return out;
}
