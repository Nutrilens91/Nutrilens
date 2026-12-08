import type { Metadata } from "next";
import Link from "next/link";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { decodeEntities } from "@/lib/admin-text";
import type { CatalogueProduct } from "@/lib/catalogue-types";
import { GRADES, REC_PROFILES, recProfile } from "@/lib/rec-profiles";
import { judgmentProgress, nextJudgmentTask } from "@/server/rec-judgments";
import { requireStaff } from "@/server/session";
import { gradeCandidate } from "../actions";

export const metadata: Metadata = { title: "Grade options", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Judgments wanted before a ranking model is trained (docs/recommender.md). */
const TARGET = 1200;

const num = (v: number | null | undefined, unit: string) => (v === null || v === undefined ? "not on label" : `${v} ${unit}`);

/** What a rater needs to compare two products. Deliberately no score, match word or rule reason. */
function Facts({ p }: { p: CatalogueProduct }) {
  return (
    <>
      <p className={s.listSub}>
        {p.categoryName || p.categoryId} · {p.kind} · {p.packSize ? `${p.packSize} ${p.kind === "drink" ? "ml" : "g"}` : "pack size not on record"}
      </p>
      <p className={s.note}>
        Per 100: energy {num(p.nutr.energy_kcal, "kcal")} · fat {num(p.nutr.fat_g, "g")} · saturates {num(p.nutr.saturates_g, "g")} · sugars{" "}
        {num(p.nutr.sugars_g, "g")} · salt {num(p.nutr.salt_g, "g")}
      </p>
      <p className={s.note}>
        <strong>Ingredients:</strong> {p.ingredients.length ? decodeEntities(p.ingredients.join(", ")) : "not on record"}
      </p>
    </>
  );
}

/**
 * Staff grade how good a swap each candidate is for a scanned product, one profile at a time.
 * Every candidate shown is one the rules engine allows for that profile; the rule score and the
 * rule order are not shown, so the grades are the rater's own.
 */
export default async function JudgmentsPage({ searchParams }: Props) {
  const session = await requireStaff();
  const sp = await searchParams;
  const profile = recProfile(typeof sp.profile === "string" ? sp.profile : "") ?? REC_PROFILES[0]!;
  const [task, progress] = await Promise.all([nextJudgmentTask(session, profile.key), judgmentProgress(session)]);
  const pct = (n: number) => (progress.doubled ? `${Math.round((100 * n) / progress.doubled)}%` : "–");

  return (
    <div className={s.pageWide}>
      <h1 className={s.h1}>Grade options</h1>
      {sp.m === "invalid" && (
        <p role="alert" className={f.error}>
          That grade wasn&apos;t saved: the product is no longer an option the rules allow, or the form was out of date.
        </p>
      )}
      <p className={s.note}>
        For each product below, say how good a swap it would be for the scanned product, for someone with this profile. Judge the food itself: is
        it the same kind of thing, would someone accept it instead? Every product listed already passes the health rules for the profile, so
        don&apos;t grade healthiness.
      </p>
      <p className={s.note}>
        {progress.total} of {TARGET} judgments ({progress.mine} yours) on {progress.pairs} pairs. Graded by two people: {progress.doubled} pairs,
        same grade {pct(progress.agreeExact)}, within one grade {pct(progress.agreeWithinOne)}.
      </p>

      <nav aria-label="Profiles" className={s.row3}>
        {progress.byProfile.map((p) => (
          <Link key={p.key} className={s.btnSecondary} href={`/admin/judgments?profile=${p.key}`} aria-current={p.key === profile.key ? "page" : undefined}>
            {p.label} ({p.total})
          </Link>
        ))}
      </nav>

      {!task && <p className={s.lead}>Nothing left to grade for this profile. Pick another one.</p>}
      {task && (
        <>
          <section className={s.card} aria-labelledby="scanned">
            <h2 id="scanned" className={s.cardTitle}>
              Scanned: {decodeEntities(task.product.name)} · {decodeEntities(task.product.brand) || "no brand"}
            </h2>
            <p className={s.listSub}>
              Profile: {profile.label}
              {task.overlap ? " · second opinion (someone else graded these too)" : ""}
            </p>
            <Facts p={task.product} />
          </section>

          {task.candidates.map((c) => (
            <section key={c.id} className={s.card} aria-labelledby={`c-${c.id}`}>
              <h2 id={`c-${c.id}`} className={s.cardTitle}>
                {decodeEntities(c.name)} · {decodeEntities(c.brand) || "no brand"}
              </h2>
              <Facts p={c} />
              <form action={gradeCandidate.bind(null, profile.key, task.product.id, c.id)} className={s.row3}>
                {GRADES.map((g) => (
                  <button key={g.grade} type="submit" name="grade" value={g.grade} className={s.btnSecondary} title={g.hint}>
                    {g.label}
                  </button>
                ))}
              </form>
            </section>
          ))}
          <p className={s.note}>
            {GRADES.map((g) => `${g.label}: ${g.hint}`).join(" ")}
          </p>
        </>
      )}
    </div>
  );
}
