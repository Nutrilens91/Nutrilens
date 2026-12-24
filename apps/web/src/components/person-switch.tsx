import Link from "next/link";
import r from "./result.module.css";

/**
 * "Who is this for?" on a result: the account holder and the people they shop for. Each is a
 * plain link to the same page with `?for=`, so it works without JavaScript; the page then checks
 * the product against that person's own needs and limits. Renders nothing when there is nobody
 * else on the account.
 */
export function PersonSwitch({ base, people, current }: { base: string; people: readonly { id: string; name: string }[]; current: string | null }) {
  if (!people.length) return null;
  const choices = [{ id: null as string | null, name: "Me" }, ...people];
  return (
    <nav className={r.who} aria-label="Who is this for?">
      <span className={r.whoLabel}>Who is this for?</span>
      {choices.map((c) => (
        <Link key={c.id ?? "me"} href={c.id ? `${base}?for=${c.id}` : base} className={c.id === current ? r.whoOn : r.whoOff} aria-current={c.id === current ? "true" : undefined} scroll={false}>
          {c.name}
        </Link>
      ))}
    </nav>
  );
}
