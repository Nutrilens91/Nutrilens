"use server";

import { parseBarcode } from "@nutrilens/rules";
import { importFromOff, seedSnapshotsNow } from "@/server/catalogue";
import { audit } from "@/server/ops";
import { SNAPSHOTS } from "@/server/popular-seed";
import { requireStaff } from "@/server/session";

/**
 * Adding products from Open Food Facts (/admin/off). Server Actions check Origin against Host
 * (CSRF, W8); each re-checks the staff role and fresh two-step verification.
 */

interface State {
  error: string;
  message?: string;
}

const MAX = 50;

/** Imports up to 50 barcodes (any separator) as unverified products. Staff. */
export async function importOffBarcodes(_prev: State, form: FormData): Promise<State> {
  const session = await requireStaff();
  const raw = String(form.get("barcodes") ?? "").slice(0, 5000);
  const tokens = raw.split(/[\s,;]+/).filter(Boolean);
  if (!tokens.length) return { error: "Enter at least one barcode." };
  if (tokens.length > MAX) return { error: `Up to ${MAX} barcodes at a time; you entered ${tokens.length}.` };

  const added: string[] = [];
  const exists: string[] = [];
  const problems: string[] = [];
  for (const t of [...new Set(tokens)]) {
    const p = parseBarcode(t);
    if (!p.ok) {
      problems.push(`${t}: not a valid barcode (${p.problem.replace("_", " ")}).`);
      continue;
    }
    const r = await importFromOff(p.gtin);
    if (r.result === "added") added.push(p.gtin);
    else if (r.result === "exists") exists.push(p.gtin);
    else if (r.result === "absent") problems.push(`${p.gtin}: Open Food Facts doesn't have it (or it has no name). Add it under New product.`);
    else problems.push(`${p.gtin}: Open Food Facts didn't answer. Try again later.`);
  }
  await audit("catalogue.off_import", { actorId: session.userId, metadata: { added: added.length, exists: exists.length, problems: problems.length } });
  const parts = [`${added.length} added as unverified`];
  if (exists.length) parts.push(`${exists.length} already in the catalogue`);
  return {
    message: `${parts.join(", ")}.${added.length ? ` New: ${added.map((g) => `off-${g}`).join(", ")}.` : ""}`,
    error: problems.join("\n"),
  };
}

/** Adds every snapshot product not yet in the catalogue (idempotent). Admins only. */
export async function seedSnapshots(): Promise<State> {
  const session = await requireStaff();
  if (session.role !== "admin") return { error: "Only admins can seed snapshots." };
  const added = await seedSnapshotsNow();
  const total = SNAPSHOTS.reduce((n, s) => n + s.products.length, 0);
  await audit("catalogue.snapshot_seeded", { actorId: session.userId, metadata: { added } });
  return { error: "", message: `${added} product(s) added from ${total} snapshot entries. The rest were already in the catalogue.` };
}
