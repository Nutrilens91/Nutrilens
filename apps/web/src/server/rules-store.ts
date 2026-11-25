import "server-only";
import { DEFAULT_RULES, nextRulesVersion, rulesImpact, upgradeRulesConfig, validateRulesConfig, type ImpactReport, type RulesConfig } from "@nutrilens/rules";
import { and, desc, eq, inArray, isNull, schema } from "@nutrilens/db";
import { toProduct } from "./catalogue";
import { getDb } from "./db";
import { audit } from "./ops";
import type { Session } from "./session";

/**
 * Rules versions (A4). The live rules are the newest published version in the database, or the
 * built-in DEFAULT_RULES before any is published. Every assessment records which version it
 * used, so results can be explained later. Drafts are previewed against the whole catalogue
 * and need a second admin to publish (enforced by a database trigger too).
 */

const g = globalThis as unknown as { __nlRules?: { at: number; rules: RulesConfig } };
const TTL_MS = 30_000;

export async function getActiveRules(): Promise<RulesConfig> {
  const hit = g.__nlRules;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rules;
  const rules = await loadPublishedRules();
  g.__nlRules = { at: Date.now(), rules };
  return rules;
}

/**
 * The live rules read straight from the database (no 30 s cache). Background re-assessment
 * uses this, so a job queued by a publish always sees the version that was just published,
 * even in another process.
 */
export async function loadPublishedRules(): Promise<RulesConfig> {
  let rules: RulesConfig = DEFAULT_RULES;
  try {
    const db = await getDb();
    const [row] = await db
      .select()
      .from(schema.rulesVersions)
      .where(eq(schema.rulesVersions.status, "published"))
      .orderBy(desc(schema.rulesVersions.publishedAt))
      .limit(1);
    if (row) {
      const v = validateRulesConfig(upgradeRulesConfig(row.config), DEFAULT_RULES);
      if (v.ok) rules = Object.freeze(v.rules);
      else console.error(JSON.stringify({ level: "error", message: `published rules ${row.version} failed validation; using built-in rules` }));
    }
  } catch {
    /* database unavailable: built-in rules */
  }
  return rules;
}

function forgetActive() {
  g.__nlRules = undefined;
}

export async function listRulesVersions() {
  const db = await getDb();
  return db.select().from(schema.rulesVersions).orderBy(desc(schema.rulesVersions.createdAt)).limit(50);
}

export async function getRulesVersion(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const db = await getDb();
  const [row] = await db.select().from(schema.rulesVersions).where(eq(schema.rulesVersions.id, id)).limit(1);
  return row ?? null;
}

type Result = { ok: true; id: string } | { ok: false; errors: string[] };

/** Saves a new draft or updates one (only its author or another admin; never once published). */
export async function saveDraft(session: Session, config: unknown, notes: string, draftId?: string): Promise<Result> {
  if (session.role !== "admin") return { ok: false, errors: ["Only admins can edit the rules."] };
  const active = await getActiveRules();
  const db = await getDb();
  if (draftId) {
    const existing = await getRulesVersion(draftId);
    if (!existing || existing.status !== "draft") return { ok: false, errors: ["This draft can no longer be edited."] };
    const v = validateRulesConfig({ ...(config as object), version: existing.version }, active);
    if (!v.ok) return v;
    await db.update(schema.rulesVersions).set({ config: v.rules as unknown as Record<string, unknown>, notes: notes.slice(0, 2000) }).where(eq(schema.rulesVersions.id, draftId));
    await audit("rules.draft_saved", { actorId: session.userId, target: `rules:${existing.version}` });
    return { ok: true, id: draftId };
  }
  const existingVersions = new Set((await listRulesVersions()).map((r) => r.version));
  let version = nextRulesVersion(active.version);
  while (existingVersions.has(version)) version = nextRulesVersion(version);
  const v = validateRulesConfig({ ...(config as object), version }, active);
  if (!v.ok) return v;
  const [row] = await db
    .insert(schema.rulesVersions)
    .values({ version, config: v.rules as unknown as Record<string, unknown>, notes: notes.slice(0, 2000), createdBy: session.userId })
    .returning({ id: schema.rulesVersions.id });
  await audit("rules.draft_created", { actorId: session.userId, target: `rules:${version}` });
  return { ok: true, id: row!.id };
}

/** How many products would change, per health need, if this draft were published. */
export async function previewImpact(draftId: string): Promise<{ report: ImpactReport; from: string; to: string } | null> {
  const draft = await getRulesVersion(draftId);
  if (!draft) return null;
  const active = await getActiveRules();
  const next = validateRulesConfig(upgradeRulesConfig(draft.config), active);
  if (!next.ok) return null;
  const db = await getDb();
  const rows = await db
    .select({ p: schema.products, v: schema.productVersions, c: schema.categories })
    .from(schema.products)
    .innerJoin(schema.productVersions, eq(schema.productVersions.id, schema.products.currentVersionId))
    .innerJoin(schema.categories, eq(schema.categories.id, schema.productVersions.categoryId))
    .where(and(isNull(schema.products.mergedIntoId), inArray(schema.products.status, ["verified", "unverified"])))
    .limit(20_000);
  return { report: rulesImpact(rows.map(toProduct), active, next.rules), from: active.version, to: draft.version };
}

export async function publishRules(session: Session, draftId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (session.role !== "admin") return { ok: false, error: "Only admins can publish rules." };
  const draft = await getRulesVersion(draftId);
  if (!draft || draft.status !== "draft") return { ok: false, error: "This draft can't be published." };
  if (draft.createdBy === session.userId) return { ok: false, error: "You wrote this draft, so another admin has to publish it." };
  const active = await getActiveRules();
  const v = validateRulesConfig(upgradeRulesConfig(draft.config), active);
  if (!v.ok) return { ok: false, error: v.errors.join(" ") };
  const db = await getDb();
  await db
    .update(schema.rulesVersions)
    .set({ status: "published", approvedBy: session.userId, publishedAt: new Date() })
    .where(and(eq(schema.rulesVersions.id, draftId), eq(schema.rulesVersions.status, "draft")));
  forgetActive();
  await audit("rules.published", { actorId: session.userId, target: `rules:${draft.version}`, metadata: { previous: active.version } });
  // H15: re-check saved and recently eaten products for everyone now, not just tonight.
  // Imported lazily: reassess.ts reads the rules from this module.
  await (await import("./reassess")).queueReassess({ reason: "rules", key: `rules:${draft.version}` });
  return { ok: true };
}

export async function discardDraft(session: Session, draftId: string): Promise<boolean> {
  if (session.role !== "admin") return false;
  const db = await getDb();
  const rows = await db
    .update(schema.rulesVersions)
    .set({ status: "discarded" })
    .where(and(eq(schema.rulesVersions.id, draftId), eq(schema.rulesVersions.status, "draft")))
    .returning({ v: schema.rulesVersions.version });
  if (rows[0]) await audit("rules.draft_discarded", { actorId: session.userId, target: `rules:${rows[0].v}` });
  return rows.length > 0;
}
