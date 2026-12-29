import type { Assessment, NoOptionsReason, Product, TrustLevel } from "@nutrilens/rules";
import { TRUST_LABEL } from "./catalogue-quality";

/** A live catalogue product as pages see it. Extends the rules engine's Product. */
export interface CatalogueProduct extends Product {
  barcode: string | null;
  status: "verified" | "unverified" | "pending" | "rejected";
  source: "nutrilens" | "off" | "foodinfo";
  versionId: string;
  versionNo: number;
  /** Normalisation notes shown to the reader (H13/H14), e.g. "Calories converted from kJ". */
  notes: string[];
  carbs_g: number | null;
  protein_g: number | null;
  fibre_g: number | null;
  /** Link to the Open Food Facts page when the data came from there (attribution, D5). */
  sourceRef: string | null;
  // ---- Fix plan 2026-11-25. Optional: results stored before it don't have them.
  /** One trust scale (P0-07, P1-09). */
  trust?: TrustLevel;
  /** Proof of Nigerian sale (P0-01). */
  origin?: "nigeria" | "unconfirmed";
  /** Sold in Nigeria by proof or by the source's countries list (P1-01). */
  soldInNigeria?: boolean;
  nafdac?: string | null;
  countries?: string[];
  certifications?: string[];
  manufacturer?: string | null;
  madeIn?: string | null;
  /** What the product is, in a sentence. */
  description?: string | null;
  /** A picture of the pack on the source's host (Foodinfo). */
  imageUrl?: string | null;
  /** The source's processing grade (NOVA) as it states it ("Ultra-processed"…): Foodinfo only. */
  processingGrade?: string | null;
  /** ISO date the data was last checked against its source or the pack (P1-10). */
  lastCheckedAt?: string | null;
  /** The label is per 100 g but it is a drink: the unit was assumed (P1-08). */
  unitGuessed?: boolean;
  /** The stored name isn't a product name (a barcode, a size, label text): hidden from search (P1-05). */
  junkName?: boolean;
  /** The name as stored, before display tidying. */
  storedName?: string;
}

export type SourceBadge = (typeof TRUST_LABEL)[TrustLevel];

/** The one trust label every product shows (P1-09). Older stored results fall back on status. */
export function trustOf(p: Pick<CatalogueProduct, "status" | "source" | "trust">): TrustLevel {
  return p.trust ?? (p.status === "verified" ? "pack_checked" : p.source === "foodinfo" ? "auto_checked" : "community");
}

export function sourceBadge(p: Pick<CatalogueProduct, "status" | "source" | "trust">): SourceBadge {
  return TRUST_LABEL[trustOf(p)];
}

export type MatchMethod = "scan" | "photo" | "manual" | "search" | "view" | "recheck" | "guest_merge";

/** How sure we are that this is the product in the person's hand (F8 "product match confidence"). */
export function matchConfidence(
  method: MatchMethod,
  source: "nutrilens" | "off" | "foodinfo",
  checked = false,
): { level: "high" | "medium"; text: string } {
  const barcode = method === "scan" || method === "photo" || method === "manual";
  // Checked against the pack: say so, as the footer does (re-audit of 2026-12-10: the card said
  // "NutriLens hasn't checked this data yet" above a footer saying it had).
  if (checked && source !== "nutrilens") {
    const from = source === "off" ? "Open Food Facts" : "Foodinfo's Nigerian database";
    return barcode
      ? { level: "high", text: `Exact barcode match. The data came from ${from} and NutriLens has checked it against the pack.` }
      : { level: "medium", text: `NutriLens has checked this data against the pack. Check the name and size match yours.` };
  }
  if (barcode && source === "off")
    return { level: "medium", text: "Barcode found in Open Food Facts. NutriLens hasn't checked this data yet, so compare it with the pack." };
  if (barcode && source === "foodinfo")
    return { level: "medium", text: "Barcode found in Foodinfo's Nigerian database. NutriLens hasn't checked this data yet, so compare it with the pack." };
  if (barcode) return { level: "high", text: "Exact barcode match." };
  if (method === "search") return { level: "medium", text: "You picked this from search. Check the name and size match your pack." };
  return { level: "medium", text: "Opened from NutriLens. Check the name and size match your pack." };
}

export interface IngredientChip {
  name: string;
  conflict: boolean;
  /** Which of its sub-ingredients conflict (ingredient-view.ts). Optional: older stored results don't have it. */
  parts?: string[];
}

/** An option as a result stores it. */
export interface OptionBrief {
  id: string;
  name: string;
  brand: string;
  score: number;
  reasons: string[];
  /** Near matches only: why it isn't a perfect match. */
  shortfall?: string[];
  /** Checked against the pack by staff. Optional: older results. */
  verified?: boolean;
  /** The pack picture, when there is one on record. Optional: older results. */
  image?: string | null;
}

/** What a scan stores (encrypted) so it can be reopened exactly as it was (F15). */
export interface ResultSnapshot {
  v: 1;
  product: CatalogueProduct;
  assessment: Assessment;
  generalScore: number | null;
  chips: IngredientChip[];
  alternatives: OptionBrief[];
  /**
   * Second tier, shown when verified alternatives are few: not yet checked by staff, so always
   * labelled as such. Optional: results stored before Nov 2026 don't have it.
   */
  unverifiedOptions?: OptionBrief[];
  /** Why there are no options at all (results.ts). Optional: older stored results don't have it. */
  noOptions?: NoOptionsReason;
  /**
   * Only when there are no options (fix list 2026-11-28 P0-1): better products that don't pass
   * every check, shown as "Better, but not a perfect match" with `shortfall`. Optional: older results.
   */
  nearMatches?: OptionBrief[];
  /** For a sugary drink: water and unsweetened drinks from any category (P0-1). Optional: older results. */
  swaps?: OptionBrief[];
  /** What to look for instead, per nutrient that matters for these needs ("Salt: look for 0.3 g or less…"). */
  lookFor?: string[];
  /** Shopping tips for each declared health need. */
  advice?: { id: string; title: string; tips: readonly string[] }[];
  /**
   * What put the options in order: "rules" or a model version (docs/recommender.md). The rules
   * engine decided which products could be offered either way. Optional: older stored results.
   */
  ranker?: string;
  method: MatchMethod;
  profileHash: string;
  createdAt: string;
}
