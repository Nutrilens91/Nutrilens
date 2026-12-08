/** Plain-language status for submitters. */
export const SUBMISSION_STATUS: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral"; text: string }> = {
  processing: { label: "Reading your photos", tone: "neutral", text: "We're reading the label. This usually takes under a minute." },
  needs_check: { label: "Check what we read", tone: "warn", text: "Check each field against the pack, fix anything wrong, then send it." },
  submitted: { label: "Waiting for review", tone: "neutral", text: "A reviewer will check it, usually within two days. You can't change it while it waits." },
  needs_fix: { label: "Fix requested", tone: "warn", text: "A reviewer asked for a change. Update it and send it again." },
  approved: { label: "Approved", tone: "good", text: "Thank you! It appears in NutriLens once a second reviewer has checked it." },
  duplicate: { label: "Already in NutriLens", tone: "good", text: "We already had this product. Thank you for helping." },
  rejected: { label: "Not added", tone: "bad", text: "We couldn't add this product." },
  withdrawn: { label: "Withdrawn", tone: "neutral", text: "You withdrew this submission." },
};

export const REPORT_STATUS: Record<string, string> = { open: "Being checked", resolved: "Fixed", dismissed: "Checked, no change needed" };

/**
 * A report's status in words (audit 2026-11-28, item 8): an open report is "Waiting for review"
 * until a reviewer claims it, and "Being checked" only while a claim is held.
 */
export function reportStatusText(r: { status: string; claimedBy: string | null; claimedUntil: Date | null }, now = new Date()): string {
  if (r.status === "open") return r.claimedBy && r.claimedUntil && r.claimedUntil > now ? "Being checked" : "Waiting for review";
  return REPORT_STATUS[r.status] ?? r.status;
}

export const REPORT_KIND_TEXT: Record<string, string> = {
  label_differs: "The label on my pack is different",
  wrong_nutrition: "Nutrition values are wrong",
  allergen_missing: "An allergen is missing",
  other: "Something else",
};

export const SLOT_TEXT: Record<string, string> = { front: "Front", ingredients: "Ingredients", nutrition: "Nutrition table", report: "Photo" };
