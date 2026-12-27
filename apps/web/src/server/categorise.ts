/**
 * Works out a product's category from its name and its Open Food Facts tags. Pure (no I/O).
 *
 * Why: a product with no category has no "better options" at all (they come from the same
 * category), and most Open Food Facts records for Nigeria carry no category tag. Names are
 * usually enough: "Thai Jasmine Rice", "Maggi star cube", "Golden Morn", "Chivita Active".
 *
 * How sure: this is the same trust level as the tag mapping done on import (off-map.ts). It
 * applies to unverified products only and says so on the product; staff set the category when
 * they verify one. It is deliberately cautious: a name that fits no rule, or fits a group
 * NutriLens has no category for, is left alone with the reason, never forced into the nearest
 * one. scripts/ops/categorise.ts reports how the rules do against products staff have filed.
 *
 * Rules are tried in order and the first match wins, so the specific ones come first
 * ("plantain chips" before "plantain", "ice tea" before "tea", "peanut butter" before "peanut").
 */
import type { ProductKind } from "@nutrilens/rules";

export type CategoryGuess =
  | { categoryId: string; basis: "tag" | "name" | "review"; rule: string; kind: ProductKind | null }
  /** Recognised, but not something NutriLens files (yet): alcohol, baby food, supplements, non-food… */
  | { categoryId: null; basis: "tag" | "name" | "review"; rule: string; reason: string };

/**
 * Filings a person has looked at, by barcode: where the Open Food Facts tags or the name put a
 * product in the wrong place (or the right one, against the name rules). These win over every
 * rule, on import, on refresh and in scripts/ops/categorise.ts, so a re-import can't undo them.
 * `to: null` means "not filed". `why` is shown on the product: "Category corrected by NutriLens: …".
 * Each was decided from the label text and the nutrition values, not from the pack.
 */
export const CORRECTIONS: ReadonlyMap<string, { to: string | null; why: string }> = new Map([
  // Tagged "salty snacks"; crackers are compared with biscuits.
  ["0608887089158", { to: "biscuits", why: "cream crackers are filed with biscuits" }],
  ["6153400011405", { to: "biscuits", why: "cream crackers are filed with biscuits" }],
  ["8710536000086", { to: "biscuits", why: "crackers are filed with biscuits" }],
  ["8710536100274", { to: "biscuits", why: "crackers are filed with biscuits" }],
  ["8710536100014", { to: "biscuits", why: "crackers are filed with biscuits" }],
  ["6154000230517", { to: "spreads", why: "it is a chocolate spread" }],
  ["5000213021828", { to: "malt-drinks", why: "it is a malt drink" }],
  // Tagged "energy drinks"; the label text reads "Hollandia yoghurt fruit drink".
  ["6151100052162", { to: "yoghurt-drinks", why: "it is a yoghurt drink" }],
  // Tagged "flours", named only "minimie". 510 kcal and 16 g sugar per 100 g: chin chin, not noodles or flour.
  ["6156000147680", { to: "snacks", why: "it is a chin chin snack" }],
  ["8594001176328", { to: "yoghurt-drinks", why: "it is a drinking yoghurt" }],
  ["8594199710472", { to: "yoghurt-drinks", why: "it is a yoghurt smoothie" }],
  // Tagged "milks"; the ingredients read "poudre de lait entier", 510 kcal per 100 g.
  ["6008155009163", { to: "milk-powder", why: "it is whole milk powder" }],
  // Made with wine.
  ["8410283346504", { to: "alcohol", why: "it is made with wine" }],
  ["8410283387224", { to: "alcohol", why: "it is made with wine" }],
  // Tagged "dietary supplements" (it is vitamin A fortified); the pack text reads "white cube sugar".
  ["6156000051512", { to: "sugar", why: "it is cube sugar" }],
  // Recommendation audit of 2026-12-04. Semolina is cooked into a swallow like the other flours; filed
  // with breakfast cereals it was the top "better option" for every corn flakes and oats.
  ["6156000022505", { to: "flour", why: "semolina is filed with flours" }],
  ["8032879537112", { to: "flour", why: "semolina is filed with flours" }],
  // Gino tomato seasoning mixes are sachets of seasoned tomato paste. Filed with seasoning cubes they were
  // rated as a 4 g "cube" (100%) and offered in place of stock cubes; filed with sauces, in place of mayonnaise.
  ["8410300362708", { to: "tomato-paste", why: "it is a seasoned tomato paste, not a stock cube" }],
  ["8410300369721", { to: "tomato-paste", why: "it is a seasoned tomato paste, not a stock cube" }],
  ["8410300371076", { to: "tomato-paste", why: "it is a seasoned tomato paste, not a stock cube" }],
  ["8410300361435", { to: "tomato-paste", why: "it is a seasoned tomato paste, not a stock cube" }],
  ["8410300363217", { to: "tomato-paste", why: "it is a seasoned tomato paste, not a sauce" }],
  ["8410300362715", { to: "tomato-paste", why: "it is a seasoned tomato paste, not a sauce" }],
  // Right where they are, against the name rules.
  ["8906018998594", { to: "biscuits", why: "it is a chocolate biscuit" }],
  ["61503939", { to: "soft-drinks", why: "it is a ready-to-drink iced tea" }],
  ["8410283312141", { to: "soft-drinks", why: "it is the alcohol-free version, made without wine" }],
]);

/** Lower case, no accents, single spaces: "Jalapeño  Poppers" → "jalapeno poppers". */
function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}&']+/gu, " ")
    .trim();
}

interface Rule {
  /** A category id, or null with `reason` for a group that is recognised but not filed. */
  to: string | null;
  reason?: string;
  re: RegExp;
  /** Categories that are always liquid: a product filed there is a drink, whatever the import guessed. */
  drink?: boolean;
  /** Wins over a loose Open Food Facts tag: a wine tagged "beverages" is alcohol, not a soft drink. */
  first?: boolean;
}

const skip = (reason: string, re: RegExp): Rule => ({ to: null, reason, re });
const food = (to: string, re: RegExp): Rule => ({ to, re });
const drink = (to: string, re: RegExp): Rule => ({ to, re, drink: true });
/** Kinds NutriLens files but doesn't rate (rules: scope.ts). The name beats a loose tag. */
const unrated = (to: string, re: RegExp, liquid = false): Rule => ({ to, re, first: true, ...(liquid ? { drink: true } : {}) });

/** The reason given for things that aren't food at all: these are kept out of the catalogue. */
export const NOT_FOOD = "not a food";

/** Tried in order against the folded name. */
const NAME_RULES: readonly Rule[] = [
  // ---- Not filed: these come first so "hair growth oil" isn't a cooking oil.
  skip(NOT_FOOD, /\b(soap|shampoo|conditioner|lotion|hair|skin ?white|skinwhite|skin doctor|toothpaste|close ?up|detergent|cleaner|des?infect\w*|air fresh\w*|deodorant|perfume|cussons|kojic|biore|dudu osun|sulfure?8|eye ?drops?|eyelear|gentamicin|lip ?balm|honeybalm|uv gel|sunscreen|cold spray|colorblock|book)\b/),
  unrated("supplements", /\b(supplements?|nahrungserganzungsmittel|multivitamin|wellman|centrum|cellgevity|capsules?|cleanse|power c|vitamin c|metronei\w*)\b/),
  unrated("baby-food", /\b(cerelac|baby|infant|nutriben|materna|follow on)\b/),
  // Not when the name says there is no alcohol in it, and not cider vinegar.
  unrated("alcohol", /^(?!.*\b(mocktail|sin alcohol|sans alcool|non alcoholic|alcohol free)\b).*\b(beer|wine|vino|tinto|vermut|verdejo|baileys|whisk(e)?y|vodka|rum|brandy|ouzo|bitters?|stout|lager|heineken|guinness|gulder|budweiser|smirnoff|hennessy|campari|orijin|desperados|cider(?! vinegar)|poire|liqueur)\b/, true),
  skip("ice cream", /\b(ice ?cream|zmrz\w*|gelato|sorbet)\b/),
  food("cakes-pastries", /\b(cake|marbre|gateau|brioche|couronne|madeleines?|tiramisu|sausage roll|croissant|muffin|doughnut|donut|pie)\b/),
  skip("a cereal or snack bar", /\b(barres?|bars?)\b/),
  // "Chicken pepper soup instant noodles" is noodles, not soup.
  skip("a ready meal", /^(?!.*\bnoodles?\b).*\b(wrap|bowl|meatballs?|tortilla|pizza|hot ?dog|cheeseburgers?|chicken bites|schnitzel|rizek|potage|soup)\b/),
  food("cheese", /\b(cheese slices?|goat cheese|raclette|fromage|leerdammer)\b/),
  skip("a spice", /^(?!.*\bnoodles?\b).*\b(curry( powder)?|spices?|ginger powder|ginger & garlic|ginger garlic)\b/),
  skip("dried or canned fruit", /\b(dried (mango|fruit|apricots?)|abricots secs|in (light |heavy )?syrup|au sirop( lourd| leger)?)\b/),
  skip("a baking mix", /\b(pan ?cake|puff ?puff) mix\b|\bbaking powder\b/),
  skip("a frozen potato product", /\b(seasoned )?fries\b|\bcrinkle cut\b/),

  // ---- Drinks.
  drink("water", /\b(table|drinking|spring|mineral|pure|bottled|sachet|sparkling|soda|purified|still|premium|swan) water\b|^water$/),
  food("chocolate-drinks", /\b(milo|bournvita|ovaltine|cocoa powder|drinking chocolate|hot chocolate|hot cocoa|food drink|chocolate (flavou?r(ed)? )?drink)\b/),
  drink("energy-drinks", /\benergy drink\b|\b(red bull|monster energy|power horse|predator energy|supa komando|fearless)\b/),
  drink("malt-drinks", /\b(malt|malta|maltina|malt drink)\b(?!.*\b(extract|vinegar|biscuit|loaf)\b)/),
  drink("yoghurt-drinks", /\byog(h)?urt drinks?\b|\bdrinking yog(h)?urt\b|\bjogurtov[ey] (smoothie|mleko)\b|\bfresh ?yo\b/),
  drink("soft-drinks", /\b(ice(d)? tea|cola|coca ?cola|cocakola|pepsi|fanta|sprite|7 ?up|mirinda|soda|gaseosa|(la )?casera|limonad[ae]|lemonade|lucozade|pocari|tonic|bitter lemon|schweppes|soft drink|mocktail|refresco|boissons? gazeuses?|smoov|bonbon anglais)\b/),
  drink("juice-drinks", /\b(juice|jus|nectar|zumo|chivita|5 ?alive|five alive|ribena|capri ?sun|fruit drink|cranberry drink)\b/),
  food("milk-powder", /\b(milk powder|powdered milk|la?i[tr] en poudre|filled milk|dried milk|dry (whole )?milk|cowbell|dano|loya)\b/),
  drink("milk", /\b(evaporated milk|uht|u h t|lait entier|lait de chez|full cream milk|fresh milk|whole milk|skimmed milk|chocolate milk|chocomilk|flavou?red milk|milk drink)\b/),
  food("tea-coffee", /\b(tea|teas|coffee|cofee|nescafe|lipton)\b/),

  // ---- Foods. Dishes and snacks named after an ingredient come before the ingredient.
  food("snacks", /\b(plantain chips|potato chips|bagel chips?|chips|crisps|chin ?chin+|chinchin|popcorn|cheese balls|pringles|kul+i ?kul+i|crostini|poppers|roasted chana|munch it)\b/),
  food("instant-noodles", /\b(noodles?|indomie|minimie|mi goreng)\b/),
  food("pasta", /\b(spaghett\w*|pasta|pates|macaroni|fettuccine|linguine|penne|fu[sz]il+i|torti|vermicelli|panzani)\b/),
  food("biscuits", /\b(biscuits?|cookies?|shortbread|crackers?|wafers?|digestives?|hobnobs|oreo|dark creams|gerble|beloxxi)\b/),
  food("breakfast-cereals", /\b(corn ?flakes|golden morn|coco ?pops|choco rings|cheerios|weetabix|granola|muesli|oats?|oatmeal|quaker|cereals?|frosties|country crisp|bran flakes)\b/),
  food("bread", /\b(bread|buns?|loaf|bagels?|baguette)\b/),
  food("spreads", /\b(margarine|magarine|peanut butter|spread|jam|marmalade|confiture|confi nature|baking butter|blue band|nutella)\b|\b(pure|blossom|natural|raw) honey\b|^honey$/),
  food("yoghurt", /\b(yog(h)?urts?|jogurt\w*|joghurt|yaourts?)\b/),
  food("seasoning-cubes", /\b(maggi|knorr|royco|onga|vegeta|bouillon|stock cubes?|seasoning( cubes?)?)\b/),
  food("tomato-paste", /\btomato (paste|puree|mix|concentrate)\b|\btomate concentre\b/),
  food("canned-fish", /\b(sardines?|mackerel|tuna|canned fish)\b/),
  food("cooking-oil", /\b(olive|vegetable|soya|soybean|palm|sunflower|groundnut|cooking|pomace|coconut|canola) oil\b|\bbratol\b|^oil$/),
  food("sauces", /\b(ketchup|mayonnaise|mayo|sauce|dressing|vinegar|vinaigre|dip|chilli)\b/),
  food("custard", /\b(custard|ogi|akamu)\b/),
  food("flour", /\b(flour|semovita|semolina|wheat ?meal|honeywell wheat|pounded yam|poundo|fufu|gar+i|amala|elubo)\b/),
  food("rice", /\b(rice|riz|reis|basmati|royal umbrella)\b/),
  food("sugar", /^(?:\w+ ){0,2}(granulated |cube |brown |white |icing )?sugar( cubes?)?$/),
  food("confectionery", /\b(chocolate|chocolat|choco|choc|candy|candies|sweets|caramels?|toffee|lollipop|gum|gumball|tic tac|m&m'?s?|bonbons?|fudge|delichoc|cacao|superchocolate|double decker|mentos)\b/),
  food("nuts", /\b(cashews?|peanuts?|groundnuts?|almonds?|pistachios?|walnuts?|mixed nuts|natural nuts|coconut flakes)\b/),
];

/**
 * Open Food Facts tags that name a group NutriLens doesn't file. They win over everything, so
 * a wine tagged "beverages" isn't a soft drink.
 */
const SKIP_TAGS: readonly [tag: string, reason: string][] = [
  ["en:ice-creams", "ice cream"],
  ["en:ice-creams-and-sorbets", "ice cream"],
];

/** Tags that name a kind NutriLens files but doesn't rate. They win over everything too. */
const UNRATED_TAGS: readonly [tag: string, ours: string][] = [
  ["en:alcoholic-beverages", "alcohol"],
  ["en:beers", "alcohol"],
  ["en:wines", "alcohol"],
  ["en:dietary-supplements", "supplements"],
  ["en:baby-foods", "baby-food"],
  ["en:baby-milks", "baby-food"],
];

/** Tags for the categories added with this categoriser (the rest are in off-map.ts). */
const EXTRA_TAGS: readonly [tag: string, ours: string][] = [
  ["en:yogurts", "yoghurt"],
  ["en:fruit-yogurts", "yoghurt"],
  ["en:plain-yogurts", "yoghurt"],
  ["en:nuts", "nuts"],
  ["en:peanuts", "nuts"],
  ["en:cashew-nuts", "nuts"],
  ["en:iced-teas", "soft-drinks"],
  ["en:soft-drinks", "soft-drinks"],
  ["en:vinegars", "sauces"],
  ["en:cheeses", "cheese"],
  ["en:cakes", "cakes-pastries"],
  ["en:pastries", "cakes-pastries"],
];

const DRINK_CATEGORIES: ReadonlySet<string> = new Set(NAME_RULES.filter((r) => r.drink && r.to).map((r) => r.to as string));

export interface CategoriseInput {
  name: string;
  /** Open Food Facts category tags, general to specific. */
  offTags?: readonly string[];
  /** The category the import's own tag mapping found, if any (off-map.ts CATEGORY_MAP). */
  mapped?: string;
  /** With a barcode, a reviewed filing (CORRECTIONS) wins over everything else. */
  barcode?: string | null;
}

/** Null when nothing is recognised at all. */
export function categorise(input: CategoriseInput): CategoryGuess | null {
  const fixed = input.barcode ? CORRECTIONS.get(input.barcode) : undefined;
  if (fixed) {
    if (fixed.to === null) return { categoryId: null, basis: "review", rule: "correction", reason: fixed.why };
    return { categoryId: fixed.to, basis: "review", rule: "correction", kind: DRINK_CATEGORIES.has(fixed.to) ? "drink" : null };
  }
  const tags = input.offTags ?? [];
  const name = fold(input.name);
  // Malt drinks are often tagged as beer on Open Food Facts; the ones sold here have no alcohol.
  if (/\bmalta?\b/.test(name) && !/\b(cerveza|beer|whisk(e)?y|vinegar|extract)\b/.test(name)) return { categoryId: "malt-drinks", basis: "name", rule: "malt", kind: "drink" };
  for (const [tag, reason] of SKIP_TAGS) if (tags.includes(tag)) return { categoryId: null, basis: "tag", rule: tag, reason };
  for (const [tag, ours] of UNRATED_TAGS) if (tags.includes(tag)) return { categoryId: ours, basis: "tag", rule: tag, kind: DRINK_CATEGORIES.has(ours) ? "drink" : null };
  // A name that says it isn't something we file, or is a kind we don't rate, beats a loose tag
  // ("Tinto de verano" tagged "beverages" is alcohol, not a soft drink).
  for (const r of NAME_RULES) {
    if (!(r.to === null || r.first) || !r.re.test(name)) continue;
    if (r.to === null) return { categoryId: null, basis: "name", rule: String(r.re), reason: r.reason ?? "not filed" };
    return { categoryId: r.to, basis: "name", rule: String(r.re), kind: r.drink ? "drink" : null };
  }

  if (input.mapped && input.mapped !== "uncategorised") return { categoryId: input.mapped, basis: "tag", rule: "off-map", kind: DRINK_CATEGORIES.has(input.mapped) ? "drink" : null };
  // Most specific tag wins: OFF lists categories from general to specific.
  for (const t of [...tags].reverse()) {
    const hit = EXTRA_TAGS.find(([tag]) => tag === t);
    if (!hit) continue;
    // Tagged yoghurt, named a drink: it is a yoghurt drink (per 100 ml, compared with other drinks).
    const id = hit[1] === "yoghurt" && /\b(drinks?|smoothie|mleko|fresh ?yo)\b/.test(name) ? "yoghurt-drinks" : hit[1];
    return { categoryId: id, basis: "tag", rule: t, kind: DRINK_CATEGORIES.has(id) ? "drink" : null };
  }
  for (const r of NAME_RULES) if (r.to !== null && r.re.test(name)) return { categoryId: r.to, basis: "name", rule: String(r.re), kind: r.drink ? "drink" : null };
  return null;
}

/** Alcohol isn't kept in the catalogue (the product owner's decision of 2026-12-27). */
export const ALCOHOL = "alcohol";
export function isAlcohol(p: { name: string; categoryId?: string; barcode?: string | null }): boolean {
  return p.categoryId === ALCOHOL || categorise({ name: p.name, barcode: p.barcode })?.categoryId === ALCOHOL;
}

/** The note a corrected product carries. */
export function correctionNote(why: string): string {
  return `Category corrected by NutriLens: ${why}.`;
}
