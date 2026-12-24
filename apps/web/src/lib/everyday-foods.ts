/**
 * The packaged foods found in most Nigerian shops and kitchens, as a checklist for the catalogue
 * (Nigerian food recognition, 2026-12-24: spaghetti and macaroni weren't recognised in testing).
 *
 * Open Food Facts and Foodinfo hold few of these, so most have to be added from the pack. The
 * coverage page (/admin/coverage) shows which lines the catalogue still lacks. A line is a
 * product people ask for by name ("Golden Penny macaroni"), whatever its pack sizes.
 *
 * This is a list of names only: it holds no label data and creates no products. Pure, no I/O.
 */

export interface EverydayLine {
  /** What staff look for on the shelf. */
  name: string;
  /**
   * Every one of these must be in the product's brand and name ("golden penny", "macaroni"), as
   * whole words. "a|b" is either spelling ("derica|de rica").
   */
  words: readonly string[];
}

export const EVERYDAY_FOODS: readonly { group: string; lines: readonly EverydayLine[] }[] = [
  {
    group: "Spaghetti, macaroni and pasta",
    lines: [
      { name: "Golden Penny Spaghetti", words: ["golden penny", "spaghetti"] },
      { name: "Golden Penny Macaroni", words: ["golden penny", "macaroni"] },
      { name: "Golden Penny Pasta Twist", words: ["golden penny", "twist"] },
      { name: "Dangote Spaghetti", words: ["dangote", "spaghetti"] },
      { name: "Dangote Macaroni", words: ["dangote", "macaroni"] },
      { name: "Honeywell Spaghetti", words: ["honeywell", "spaghetti"] },
      { name: "Honeywell Macaroni", words: ["honeywell", "macaroni"] },
      { name: "Crown Premium Spaghetti", words: ["crown", "spaghetti"] },
      { name: "Crown Premium Macaroni", words: ["crown", "macaroni"] },
      { name: "Auntie B Spaghetti", words: ["auntie b", "spaghetti"] },
      { name: "Power Pasta Spaghetti", words: ["power pasta"] },
    ],
  },
  {
    group: "Instant noodles",
    lines: [
      { name: "Indomie Chicken", words: ["indomie", "chicken"] },
      { name: "Indomie Onion Chicken", words: ["indomie", "onion"] },
      { name: "Indomie Oriental Fried Noodles", words: ["indomie", "oriental"] },
      { name: "Minimie Noodles", words: ["minimie", "noodles"] },
      { name: "Mimee Noodles", words: ["mimee"] },
      { name: "Supreme Noodles", words: ["supreme", "noodles"] },
      { name: "Golden Penny Noodles", words: ["golden penny", "noodles"] },
      { name: "Honeywell Noodles", words: ["honeywell", "noodles"] },
      { name: "Tummy Tummy Noodles", words: ["tummy tummy"] },
      { name: "Chikki Noodles", words: ["chikki"] },
    ],
  },
  {
    group: "Rice, flour and swallow",
    lines: [
      { name: "Golden Penny Semovita", words: ["semovita"] },
      { name: "Honeywell Semolina", words: ["honeywell", "semolina"] },
      { name: "Honeywell Wheat Meal", words: ["honeywell", "wheat"] },
      { name: "Golden Penny Flour", words: ["golden penny", "flour"] },
      { name: "Dangote Flour", words: ["dangote", "flour"] },
      { name: "Mama Gold Flour", words: ["mama gold", "flour"] },
      { name: "Ola-Ola Pounded Yam", words: ["ola ola|olaola"] },
      { name: "Ayoola Poundo Yam", words: ["ayoola"] },
      { name: "Mama Gold Rice", words: ["mama gold", "rice"] },
      { name: "Mama's Pride Rice", words: ["mama s pride|mamas pride"] },
      { name: "Royal Stallion Rice", words: ["royal stallion"] },
      { name: "Caprice Rice", words: ["caprice"] },
      { name: "Big Bull Rice", words: ["big bull"] },
    ],
  },
  {
    group: "Tomato paste and seasoning",
    lines: [
      { name: "Gino Tomato Paste", words: ["gino", "tomato"] },
      { name: "Tasty Tom Tomato Mix", words: ["tasty tom"] },
      { name: "Derica Tomato Paste", words: ["derica|de rica", "tomato"] },
      { name: "Sonia Tomato Mix", words: ["sonia", "tomato"] },
      { name: "Maggi Star Cube", words: ["maggi", "star"] },
      { name: "Maggi Chicken Cube", words: ["maggi", "chicken"] },
      { name: "Knorr Chicken Cube", words: ["knorr", "chicken"] },
      { name: "Royco Cube", words: ["royco"] },
      { name: "Onga Seasoning", words: ["onga"] },
      { name: "Mr Chef Seasoning", words: ["mr chef"] },
      { name: "Dangote Salt", words: ["dangote", "salt"] },
    ],
  },
  {
    group: "Milk and breakfast",
    lines: [
      { name: "Peak Evaporated Milk", words: ["peak", "evaporated"] },
      { name: "Peak Milk Powder", words: ["peak", "powder"] },
      { name: "Three Crowns Milk", words: ["three crowns"] },
      { name: "Dano Milk Powder", words: ["dano"] },
      { name: "Cowbell Milk Powder", words: ["cowbell"] },
      { name: "Loya Milk Powder", words: ["loya"] },
      { name: "Milo", words: ["milo"] },
      { name: "Bournvita", words: ["bournvita"] },
      { name: "Ovaltine", words: ["ovaltine"] },
      { name: "Golden Morn", words: ["golden morn"] },
      { name: "Kellogg's Corn Flakes", words: ["kellogg s|kelloggs|kellogg", "corn"] },
      { name: "Nasco Corn Flakes", words: ["nasco", "corn"] },
      { name: "Quaker Oats", words: ["quaker"] },
      { name: "Checkers Custard", words: ["checkers", "custard"] },
      { name: "Lipton Yellow Label Tea", words: ["lipton"] },
      { name: "Top Tea", words: ["top tea"] },
      { name: "Nescafé", words: ["nescafe"] },
    ],
  },
  {
    group: "Cooking oil, sugar and spreads",
    lines: [
      { name: "Devon King's Oil", words: ["king s|kings", "oil"] },
      { name: "Power Oil", words: ["power oil"] },
      { name: "Mamador Oil", words: ["mamador"] },
      { name: "Golden Terra Soya Oil", words: ["golden terra"] },
      { name: "Sunola Oil", words: ["sunola"] },
      { name: "Dangote Sugar", words: ["dangote", "sugar"] },
      { name: "Golden Penny Sugar", words: ["golden penny", "sugar"] },
      { name: "St Louis Sugar", words: ["st louis"] },
      { name: "Blue Band Margarine", words: ["blue band"] },
      { name: "Nutzy Peanut Butter", words: ["nutzy"] },
    ],
  },
  {
    group: "Biscuits, snacks and canned fish",
    lines: [
      { name: "Yale Cabin Biscuit", words: ["yale"] },
      { name: "Oxford Cabin Biscuit", words: ["oxford"] },
      { name: "Beloxxi Cream Crackers", words: ["beloxxi"] },
      { name: "McVitie's Digestive", words: ["digestive"] },
      { name: "Gala Sausage Roll", words: ["gala"] },
      { name: "Minimie Chin Chin", words: ["minimie", "chin|chinchin"] },
      { name: "Titus Sardines", words: ["titus"] },
      { name: "Geisha Mackerel", words: ["geisha"] },
    ],
  },
  {
    group: "Drinks",
    lines: [
      { name: "Coca-Cola", words: ["coca cola|cocacola|coke"] },
      { name: "Fanta", words: ["fanta"] },
      { name: "Sprite", words: ["sprite"] },
      { name: "Pepsi", words: ["pepsi"] },
      { name: "7Up", words: ["7up|7 up|seven up"] },
      { name: "Bigi Cola", words: ["bigi"] },
      { name: "La Casera", words: ["casera"] },
      { name: "Maltina", words: ["maltina"] },
      { name: "Malta Guinness", words: ["malta guinness"] },
      { name: "Amstel Malta", words: ["amstel"] },
      { name: "Chivita Juice", words: ["chivita"] },
      { name: "Five Alive", words: ["five alive|5 alive|5alive"] },
      { name: "Hollandia Yoghurt", words: ["hollandia", "yoghurt|yogurt"] },
      { name: "Fearless Energy Drink", words: ["fearless"] },
      { name: "Lucozade", words: ["lucozade"] },
      { name: "Eva Water", words: ["eva", "water"] },
      { name: "Aquafina Water", words: ["aquafina"] },
      { name: "Nestlé Pure Life Water", words: ["pure life"] },
    ],
  },
];

/** Lower case, no accents, letters and digits only: "Devon King's" → "devon king s", "7-Up" → "7 up". */
export function foldWords(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** True when a product's brand and name say this line: every word group, as whole words. */
export function isLine(line: EverydayLine, brand: string, name: string): boolean {
  return isLineText(line, foldWords(`${brand} ${name}`));
}

/** The same, for a brand and name already folded with foldWords() (the coverage report checks every product against every line). */
export function isLineText(line: EverydayLine, folded: string): boolean {
  const text = ` ${folded} `;
  return line.words.every((w) => w.split("|").some((alt) => text.includes(` ${alt} `)));
}
