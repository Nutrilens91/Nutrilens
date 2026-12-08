import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, ne, schema } from "@nutrilens/db";
import { assess, wantsBetterOption } from "@nutrilens/rules";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { GRADES, REC_PROFILES, recProfile, type RecProfile } from "@/lib/rec-profiles";
import { getProduct } from "./catalogue";
import { getDb } from "./db";
import { widePool } from "./results";
import { getActiveRules } from "./rules-store";
import type { Session } from "./session";
import { PRODUCT_ID_RE } from "./snapshots";

/**
 * Staff judgments of options (docs/recommender.md): for a profile and a scanned product, how good
 * a swap is each candidate the rules engine would allow? The grades are the labels the ranking
 * model is trained and tested on.
 *
 * - Only candidates the rules engine made eligible are ever shown or accepted, so a grade can't
 *   teach the model to prefer something the rules exclude.
 * - Raters see the products, not the rule score or the rule order (candidates come in an order
 *   fixed per rater), so the grades aren't a copy of the rule sort.
 * - About one judgment in ten is a pair another rater already graded, to measure agreement.
 * - Nothing personal: staff ids and catalogue ids only. rec_judgments is a staff table.
 */

/** Candidates shown for one scanned product. */
export const TASK_SIZE = 8;
/** Share of a rater's judgments that should be pairs someone else graded too. */
export const OVERLAP_SHARE = 0.1;
/** How many products are tried when looking for one with something left to grade. */
const MAX_TRIED = 60;

const isStaff = (s: Session) => s.role === "admin" || s.role === "reviewer";
const order = (seed: string, id: string) => createHash("sha256").update(`${seed}:${id}`).digest("hex");
const pairKey = (productId: string, candidateId: string) => `${productId}\u0000${candidateId}`;

export interface JudgmentTask {
  profile: RecProfile;
  product: CatalogueProduct;
  /** Up to TASK_SIZE candidates this rater hasn't graded, in an order that says nothing about the rules. */
  candidates: CatalogueProduct[];
  /** These are pairs another rater graded (the agreement sample). */
  overlap: boolean;
}

/** The eligible candidates of one product for a profile that `skip` doesn't hold; `only` narrows them further. */
async function ungraded(productId: string, profile: RecProfile, seed: string, skip: Set<string>, only?: Set<string>): Promise<{ product: CatalogueProduct; candidates: CatalogueProduct[] } | null> {
  const input = await getProduct(productId);
  if (!input) return null;
  // Options are offered for products that aren't already a good match: grade those.
  if (!wantsBetterOption(assess(input, profile.needs, await getActiveRules()))) return null;
  const { product, gate } = await widePool(input, profile.needs);
  const candidates = gate.eligible
    .map((e) => e.product as CatalogueProduct)
    .filter((c) => !skip.has(pairKey(product.id, c.id)) && (!only || only.has(c.id)))
    .sort((a, b) => order(seed, a.id).localeCompare(order(seed, b.id)))
    .slice(0, TASK_SIZE);
  return candidates.length ? { product, candidates } : null;
}

/** The next product and candidates for this rater to grade under a profile, or null when there is nothing left. */
export async function nextJudgmentTask(session: Session, profileKey: string): Promise<JudgmentTask | null> {
  const profile = recProfile(profileKey);
  if (!profile || !isStaff(session)) return null;
  const db = await getDb();
  const seed = `${session.userId}:${profile.key}`;
  const [mine, others] = await Promise.all([
    db.select({ productId: schema.recJudgments.productId, candidateId: schema.recJudgments.candidateId }).from(schema.recJudgments).where(and(eq(schema.recJudgments.raterId, session.userId), eq(schema.recJudgments.profileKey, profile.key))),
    db.select({ productId: schema.recJudgments.productId, candidateId: schema.recJudgments.candidateId }).from(schema.recJudgments).where(and(ne(schema.recJudgments.raterId, session.userId), eq(schema.recJudgments.profileKey, profile.key))),
  ]);
  const done = new Set(mine.map((j) => pairKey(j.productId, j.candidateId)));
  const theirs = new Map<string, Set<string>>();
  for (const j of others) {
    if (done.has(pairKey(j.productId, j.candidateId))) continue;
    if (!theirs.has(j.productId)) theirs.set(j.productId, new Set());
    theirs.get(j.productId)!.add(j.candidateId);
  }

  // Behind on the agreement sample: take pairs someone else graded.
  const shared = new Set(others.map((j) => pairKey(j.productId, j.candidateId)));
  const overlapDone = mine.filter((j) => shared.has(pairKey(j.productId, j.candidateId))).length;
  if (theirs.size && overlapDone < Math.ceil((mine.length + 1) * OVERLAP_SHARE)) {
    for (const productId of [...theirs.keys()].sort((a, b) => order(seed, a).localeCompare(order(seed, b))).slice(0, MAX_TRIED)) {
      const t = await ungraded(productId, profile, seed, done, theirs.get(productId));
      if (t) return { profile, ...t, overlap: true };
    }
  }

  const live = await db
    .select({ id: schema.products.id })
    .from(schema.products)
    .where(and(inArray(schema.products.status, ["verified", "unverified"]), isNull(schema.products.mergedIntoId)));
  const ids = live.map((r) => r.id).sort((a, b) => order(seed, a).localeCompare(order(seed, b)));
  let tried = 0;
  for (const productId of ids) {
    if (tried++ >= MAX_TRIED) break;
    const t = await ungraded(productId, profile, seed, done);
    if (t) return { profile, ...t, overlap: false };
  }
  return null;
}

export interface JudgmentInput {
  profileKey: string;
  productId: string;
  candidateId: string;
  grade: number;
}

/**
 * Stores (or changes) this rater's grade for a pair. Refused unless the candidate is one the
 * rules engine allows for that product and profile right now.
 */
export async function saveJudgment(session: Session, input: JudgmentInput): Promise<"saved" | "invalid"> {
  const profile = recProfile(input.profileKey);
  if (!profile || !isStaff(session)) return "invalid";
  if (!GRADES.some((g) => g.grade === input.grade)) return "invalid";
  if (!PRODUCT_ID_RE.test(input.productId) || !PRODUCT_ID_RE.test(input.candidateId) || input.productId === input.candidateId) return "invalid";
  const scanned = await getProduct(input.productId);
  if (!scanned || scanned.id !== input.productId) return "invalid";
  const { gate } = await widePool(scanned, profile.needs);
  if (!gate.eligible.some((e) => e.product.id === input.candidateId)) return "invalid";
  const db = await getDb();
  await db
    .insert(schema.recJudgments)
    .values({ raterId: session.userId, profileKey: profile.key, productId: input.productId, candidateId: input.candidateId, grade: input.grade })
    .onConflictDoUpdate({
      target: [schema.recJudgments.raterId, schema.recJudgments.profileKey, schema.recJudgments.productId, schema.recJudgments.candidateId],
      set: { grade: input.grade, createdAt: new Date() },
    });
  return "saved";
}

export interface JudgmentProgress {
  /** Judgments by everyone, and by this rater. */
  total: number;
  mine: number;
  /** Distinct (profile, product, candidate) pairs graded. */
  pairs: number;
  byProfile: { key: string; label: string; total: number; mine: number }[];
  /** Pairs graded by two or more raters, and how often the first two agree. */
  doubled: number;
  agreeExact: number;
  agreeWithinOne: number;
}

export async function judgmentProgress(session: Session): Promise<JudgmentProgress> {
  const db = await getDb();
  const rows = isStaff(session) ? await db.select().from(schema.recJudgments).orderBy(schema.recJudgments.createdAt) : [];
  const byPair = new Map<string, number[]>();
  for (const r of rows) {
    const k = `${r.profileKey}\u0000${pairKey(r.productId, r.candidateId)}`;
    byPair.set(k, [...(byPair.get(k) ?? []), r.grade]);
  }
  const two = [...byPair.values()].filter((g) => g.length >= 2);
  return {
    total: rows.length,
    mine: rows.filter((r) => r.raterId === session.userId).length,
    pairs: byPair.size,
    byProfile: REC_PROFILES.map((p) => ({
      key: p.key,
      label: p.label,
      total: rows.filter((r) => r.profileKey === p.key).length,
      mine: rows.filter((r) => r.profileKey === p.key && r.raterId === session.userId).length,
    })),
    doubled: two.length,
    agreeExact: two.filter((g) => g[0] === g[1]).length,
    agreeWithinOne: two.filter((g) => Math.abs(g[0]! - g[1]!) <= 1).length,
  };
}
