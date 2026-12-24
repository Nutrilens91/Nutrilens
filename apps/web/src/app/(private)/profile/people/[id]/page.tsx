import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AboutEditor } from "@/components/about-editor";
import { DailyLimits } from "@/components/daily-limits";
import f from "@/components/forms.module.css";
import { NeedsEditor } from "@/components/needs-editor";
import { Notice } from "@/components/notice";
import s from "@/components/ui.module.css";
import { getMyPeople } from "@/server/dal";
import { requireOnboarded } from "@/server/session";
import { wordInterpreterProvider } from "@/server/word-interpreter";

export const metadata: Metadata = { title: "Someone you shop for", robots: { index: false } };

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

/**
 * One of the people an account shops for ("Who do you shop for?"): their age and size, their
 * health needs, and the daily limits those lead to. The same editors as the account holder's;
 * everything is kept inside the account holder's encrypted health profile.
 */
export default async function PersonPage({ params, searchParams }: Props) {
  const session = await requireOnboarded();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const person = (await getMyPeople(session)).find((p) => p.id === id);
  // Someone else's id gives the same 404 as one that doesn't exist.
  if (!person) notFound();
  return (
    <div className={s.page}>
      <div className={s.pageHead}>
        <div className={s.pageHeadText}>
          <p className={s.kicker}>
            <Link href="/profile#people">Profile</Link> · Who you shop for
          </p>
          <h1 className={s.h1}>{person.name}</h1>
          <p className={s.lead}>
            What you add here is used only for {person.name}&apos;s results: their own limits and their own allergy checks.
          </p>
        </div>
      </div>
      <Notice e={sp.e} m={sp.m} />
      <div className={s.split}>
        <div className={s.splitMain}>
          <section className={s.card} aria-labelledby="about">
            <h2 id="about" className={s.cardTitle}>
              About {person.name}
            </h2>
            <AboutEditor initial={person.needs.about ?? {}} personId={person.id} name={person.name} />
          </section>
          <section className={s.card} aria-labelledby="needs">
            <h2 id="needs" className={s.cardTitle}>
              {person.name}&apos;s health needs
            </h2>
            <NeedsEditor initial={person.needs} personId={person.id} asksAi={wordInterpreterProvider() !== "none"} stepped />
          </section>
        </div>
        <div className={s.splitAside}>
          <DailyLimits needs={person.needs} name={person.name} />
          <section className={s.card} aria-labelledby="remove">
            <h2 id="remove" className={s.cardTitle}>
              Remove {person.name}
            </h2>
            <p className={s.note}>This deletes what you told NutriLens about {person.name} and what was logged for them. It can&apos;t be undone.</p>
            <form method="post" action="/api/me/people" className={f.form}>
              <input type="hidden" name="action" value="remove" />
              <input type="hidden" name="id" value={person.id} />
              <button className={f.danger} type="submit">
                Remove {person.name}
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
