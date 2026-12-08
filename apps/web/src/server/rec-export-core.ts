/**
 * What leaves the database for training (docs/recommender.md). Pure functions: the script
 * scripts/ops/export-training.ts reads the rows and writes the files; tests call these directly.
 * No "server-only" import and no "@/" aliases.
 *
 * Events are personal data. Before they leave:
 * - user ids and scan ids are replaced by ids made up for this export only, so two exports
 *   can't be joined on a person;
 * - times are cut to the day;
 * - an impression is dropped when its combination of health conditions is shared by fewer than
 *   `minPeople` people in the export, so a rare combination can't point at one person.
 * What comes out is still personal data (pseudonymous): keep it off shared drives and out of
 * git, and delete it once the model is trained.
 */
import type { Features } from "./rec-features";

export interface EventRow {
  userId: string;
  impressionId: string;
  productId: string;
  candidateId: string;
  position: number;
  event: "shown" | "tapped" | "compared" | "saved" | "eaten";
  ranker: string;
  shuffled: boolean;
  featuresEnc: string | null;
  createdAt: Date;
}

export interface ExportedEvent {
  query_id: string;
  person: string;
  scanned_id: string;
  candidate_id: string;
  position: number;
  shuffled: boolean;
  ranker: string;
  day: string;
  tapped: boolean;
  compared: boolean;
  saved: boolean;
  eaten: boolean;
  features: Features;
}

export interface EventExportStats {
  people: number;
  impressions: number;
  rows: number;
  /** Impressions left out because no feature snapshot could be read. */
  unreadable: number;
  /** Impressions left out because too few people share the condition combination. */
  rare: number;
  rareCombinations: number;
}

export const MIN_PEOPLE = 5;

const conditionsOf = (f: Features) =>
  Object.keys(f)
    .filter((k) => k.startsWith("cond_") && f[k] === 1)
    .sort()
    .join("+");

export function exportEvents(
  rows: readonly EventRow[],
  open: (userId: string, enc: string) => Features | null,
  opts: { minPeople?: number; newId: () => string },
): { events: ExportedEvent[]; stats: EventExportStats } {
  const minPeople = Math.max(1, Math.floor(opts.minPeople ?? MIN_PEOPLE));
  type Impression = { userId: string; shown: { row: EventRow; features: Features }[]; did: Map<string, Set<string>>; combo: string };
  const impressions = new Map<string, Impression>();
  const key = (r: EventRow) => `${r.userId}\u0000${r.impressionId}`;
  for (const r of rows) {
    if (!impressions.has(key(r))) impressions.set(key(r), { userId: r.userId, shown: [], did: new Map(), combo: "" });
    const imp = impressions.get(key(r))!;
    if (r.event === "shown") {
      const features = r.featuresEnc ? open(r.userId, r.featuresEnc) : null;
      if (features) imp.shown.push({ row: r, features });
    } else {
      if (!imp.did.has(r.candidateId)) imp.did.set(r.candidateId, new Set());
      imp.did.get(r.candidateId)!.add(r.event);
    }
  }

  const stats: EventExportStats = { people: 0, impressions: 0, rows: 0, unreadable: 0, rare: 0, rareCombinations: 0 };
  const readable: Impression[] = [];
  const peopleByCombo = new Map<string, Set<string>>();
  for (const imp of impressions.values()) {
    if (!imp.shown.length) {
      stats.unreadable++;
      continue;
    }
    imp.combo = conditionsOf(imp.shown[0]!.features);
    if (!peopleByCombo.has(imp.combo)) peopleByCombo.set(imp.combo, new Set());
    peopleByCombo.get(imp.combo)!.add(imp.userId);
    readable.push(imp);
  }
  stats.rareCombinations = [...peopleByCombo.values()].filter((p) => p.size < minPeople).length;

  const person = new Map<string, string>();
  const events: ExportedEvent[] = [];
  for (const imp of readable) {
    if (peopleByCombo.get(imp.combo)!.size < minPeople) {
      stats.rare++;
      continue;
    }
    if (!person.has(imp.userId)) person.set(imp.userId, opts.newId());
    const query = opts.newId();
    stats.impressions++;
    for (const { row, features } of imp.shown.sort((a, b) => a.row.position - b.row.position)) {
      const did = imp.did.get(row.candidateId) ?? new Set<string>();
      events.push({
        query_id: query,
        person: person.get(imp.userId)!,
        scanned_id: row.productId,
        candidate_id: row.candidateId,
        position: row.position,
        shuffled: row.shuffled,
        ranker: row.ranker,
        day: row.createdAt.toISOString().slice(0, 10),
        tapped: did.has("tapped"),
        compared: did.has("compared"),
        saved: did.has("saved"),
        eaten: did.has("eaten"),
        features,
      });
    }
  }
  stats.people = person.size;
  stats.rows = events.length;
  // Not in database order: the order of a file shouldn't say who came first.
  events.sort((a, b) => a.query_id.localeCompare(b.query_id) || a.position - b.position);
  return { events, stats };
}

export interface JudgmentRow {
  raterId: string;
  profileKey: string;
  productId: string;
  candidateId: string;
  grade: number;
}

export interface ExportedJudgment {
  query_id: string;
  profile: string;
  scanned_id: string;
  candidate_id: string;
  /** The raters' grades for the pair, averaged and rounded to a whole grade. */
  grade: number;
  grades: number[];
  features: Features;
}

/**
 * One line per graded pair. `featuresFor` gives the pair's features as the app would compute them
 * today, or null when the candidate is no longer one the rules engine allows (it is left out).
 */
export async function exportJudgments(
  rows: readonly JudgmentRow[],
  featuresFor: (profileKey: string, productId: string, candidateIds: string[]) => Promise<Map<string, Features>>,
): Promise<{ judgments: ExportedJudgment[]; stats: { judgments: number; pairs: number; exported: number; noLongerEligible: number; raters: number } }> {
  const queries = new Map<string, Map<string, number[]>>();
  for (const r of rows) {
    const q = `${r.profileKey}|${r.productId}`;
    if (!queries.has(q)) queries.set(q, new Map());
    const pairs = queries.get(q)!;
    pairs.set(r.candidateId, [...(pairs.get(r.candidateId) ?? []), r.grade]);
  }
  const judgments: ExportedJudgment[] = [];
  let pairs = 0;
  for (const q of [...queries.keys()].sort()) {
    const [profile, scanned] = q.split("|") as [string, string];
    const byCandidate = queries.get(q)!;
    pairs += byCandidate.size;
    const features = await featuresFor(profile, scanned, [...byCandidate.keys()]);
    for (const candidate of [...byCandidate.keys()].sort()) {
      const f = features.get(candidate);
      if (!f) continue;
      const grades = byCandidate.get(candidate)!;
      judgments.push({ query_id: q, profile, scanned_id: scanned, candidate_id: candidate, grade: Math.round(grades.reduce((a, b) => a + b, 0) / grades.length), grades, features: f });
    }
  }
  return { judgments, stats: { judgments: rows.length, pairs, exported: judgments.length, noLongerEligible: pairs - judgments.length, raters: new Set(rows.map((r) => r.raterId)).size } };
}
