import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { UnlistedEstimate } from "@/components/estimate";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { askOn } from "@/server/ask";
import { needsOf } from "@/server/dal";
import { unlistedByName } from "@/server/estimates";
import { possibleMatches } from "@/server/label-check";
import { researchProduct } from "@/server/product-research";
import { parseWhat } from "@/server/result-advice";
import { getActiveRules } from "@/server/rules-store";
import { requireOnboarded } from "@/server/session";

export const metadata: Metadata = { title: "Estimated rating", robots: { index: false } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * A rating for a product by its name alone (2026-12-27): typed, or read off a photo of the front
 * of the pack. Products NutriLens already has come first, as those are rated from their record;
 * below them, an estimate from what the web and the catalogue say, checked against the person's
 * own needs. Nothing is stored about them.
 */
export default async function CheckByNamePage({ searchParams }: Props) {
  const session = await requireOnboarded();
  const sp = await searchParams;
  const name = parseWhat(sp.name);
  if (!name) redirect("/scan");
  const barcode = typeof sp.barcode === "string" && /^\d{8,14}$/.test(sp.barcode) ? sp.barcode : null;
  const [who, rules, matches, first] = await Promise.all([needsOf(session, typeof sp.for === "string" ? sp.for : null), getActiveRules(), possibleMatches({ name }), unlistedByName(name)]);
  const href = (personId: string | null) => `/check?${new URLSearchParams({ name, ...(barcode ? { barcode } : {}), ...(personId ? { for: personId } : {}) })}`;
  return (
    <div className={s.page}>
      <p className={s.kicker}>
        <Link href="/scan">‹ Back to scanning</Link>
      </p>
      <h1 className={s.h1}>{name}</h1>
      {who.people.length > 0 && (
        <p className={s.note}>
          For: {who.personId ? <Link href={href(null)}>you</Link> : <strong>you</strong>}
          {who.people.map((p) => (
            <span key={p.id}> · {p.id === who.personId ? <strong>{p.name}</strong> : <Link href={href(p.id)}>{p.name}</Link>}</span>
          ))}
        </p>
      )}
      {matches.length > 0 && (
        <section className={s.card} aria-labelledby="matches-h">
          <h2 id="matches-h" className={s.cardTitle}>
            Is it one of these?
          </h2>
          <p className={s.note}>NutriLens has a record of these, so their ratings are firmer than the estimate below.</p>
          <ul>
            {matches.map((m) => (
              <li key={m.id}>
                <Link href={`/result/${m.id}${who.personId ? `?for=${who.personId}` : ""}`}>
                  {m.brand} {m.name}
                  {m.packSize ? ` (${m.packSize} ${m.kind === "drink" ? "ml" : "g"})` : ""}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <UnlistedEstimate name={name} first={first} research={researchProduct(session.userId, { name, barcode })} needs={who.needs} rules={rules} who={who.who} />
      <section className={s.card} aria-labelledby="firmer">
        <h2 id="firmer" className={s.cardTitle}>
          Get a firmer answer
        </h2>
        <p className={s.lead}>A photo of the ingredients and the nutrition table lets NutriLens check this pack itself.</p>
        <p className={s.row3}>
          <Link className={s.btn} href="/scan/label">
            Photograph the label
          </Link>
          {/* With the adviser off, the same page checks what the pack says by the fixed rules alone. */}
          <Link className={s.btnSecondary} href={`/ask?${new URLSearchParams({ unlisted: "1", what: name, ...(who.personId ? { for: who.personId } : {}) })}`} prefetch={false}>
            {askOn() ? "Ask about it" : "Type what the pack says"}
          </Link>
          <Link className={s.btnSecondary} href={barcode ? `/submit?barcode=${barcode}` : "/submit"}>
            Add this product
          </Link>
        </p>
      </section>
      <form method="get" action="/check" className={f.field}>
        {barcode && <input type="hidden" name="barcode" value={barcode} />}
        {who.personId && <input type="hidden" name="for" value={who.personId} />}
        <label htmlFor="check-name">Not the right name?</label>
        <input id="check-name" className={f.input} name="name" defaultValue={name} minLength={2} maxLength={80} required autoComplete="off" />
        <button type="submit" className={s.btnSecondary}>
          Check this name
        </button>
      </form>
    </div>
  );
}
