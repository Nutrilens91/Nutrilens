/**
 * Where to buy a product that has no stored offer (offers.ts): the big Nigerian online shops
 * (owner's decision, 2027-01-02). Each opens that shop's own search for the product, after the
 * shopper confirms. Nothing is pulled from the shops: no price, no stock, no pictures.
 *
 * Each link is a fixed address on the shop's own site with the product's name as the search
 * words, so nothing a visitor sends can change where it goes. Pure: no settings, no database.
 */

const SHOPS = [
  { shop: "Jumia", url: "https://www.jumia.com.ng/catalog/", param: "q" },
  { shop: "Konga", url: "https://www.konga.com/search", param: "search" },
] as const;

export interface ShopSearchLink {
  shop: string;
  href: string;
}

/** The words to search for: the brand and the name, the brand once even when the name starts with it. */
export function shopSearchWords(brand: string | null | undefined, name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  const b = (brand ?? "").trim().replace(/\s+/g, " ");
  const words = b && !n.toLowerCase().includes(b.toLowerCase()) ? `${b} ${n}` : n;
  return words.slice(0, 80).trim();
}

export function shopSearchLinks(brand: string | null | undefined, name: string): ShopSearchLink[] {
  const words = shopSearchWords(brand, name);
  if (words.length < 2) return [];
  return SHOPS.map(({ shop, url, param }) => ({ shop, href: `${url}?${new URLSearchParams({ [param]: words })}` }));
}
