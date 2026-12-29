/**
 * The catalogue editor's sections (components/product-editor.tsx), in order. Kept outside the
 * client component so a server page can list them too (the "Sections" links on New product).
 */
export const EDITOR_SECTIONS = [
  { id: "pe-what", title: "What it is" },
  { id: "pe-ingredients", title: "Ingredients" },
  { id: "pe-nutrition", title: "Nutrition" },
  { id: "pe-about", title: "About the product" },
  { id: "pe-save", title: "Check and save" },
] as const;
