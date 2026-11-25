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

export const REPORT_KIND_TEXT: Record<string, string> = {
  label_differs: "The label on my pack is different",
  wrong_nutrition: "Nutrition values are wrong",
  allergen_missing: "An allergen is missing",
  other: "Something else",
};

export const SLOT_TEXT: Record<string, string> = { front: "Front", ingredients: "Ingredients", nutrition: "Nutrition table", report: "Photo" };
