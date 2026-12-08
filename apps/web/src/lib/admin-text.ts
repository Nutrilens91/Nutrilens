/**
 * Small text helpers for the admin console (audit 2026-11-28). Pure, so they can be unit-tested.
 */

const ENTITIES: Readonly<Record<string, string>> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&#39;": "'", "&#039;": "'", "&apos;": "'" };

/**
 * Text stored with HTML entities from an import ("&lt;0.6" in Open Food Facts data) as the
 * characters they stand for ("<0.6"). A small safe set only, in one pass, so "&amp;lt;" becomes
 * "&lt;" (what was typed), not "<". The result is still plain text: React escapes it when it
 * renders, so nothing is ever shown as HTML.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&(?:lt|gt|amp|quot|apos|#0?39);/g, (m) => ENTITIES[m] ?? m);
}

/**
 * A preview of longer text: at most `max` characters, cut at a word boundary with "…" added,
 * so a cut never changes the meaning ("please check against pack" never becomes "please check
 * again"). Whitespace is collapsed. Text that fits is returned whole.
 */
export function previewText(text: string, max = 80): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const room = t.slice(0, Math.max(1, max - 1));
  // The last space inside the room; if the next character is a space, the room ends on a word.
  const cut = t.charAt(room.length) === " " ? room.length : room.lastIndexOf(" ");
  // One very long word: cut it rather than show nothing.
  const head = (cut > 0 ? room.slice(0, cut) : room).replace(/[\s,;:.\-–—]+$/, "");
  return `${head}…`;
}

/** "Coco Pops (Kellogg's)": a product as people know it. Falls back to the id when it's gone. */
export function productLabel(id: string, product: { name: string; brand: string } | null | undefined): string {
  if (!product) return id;
  const name = decodeEntities(product.name).trim();
  const brand = decodeEntities(product.brand).trim();
  if (!name) return brand ? `${id} (${brand})` : id;
  return brand && !name.toLowerCase().includes(brand.toLowerCase()) ? `${name} (${brand})` : name;
}
