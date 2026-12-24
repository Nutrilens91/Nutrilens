import type { NextRequest } from "next/server";
import { addPerson, removePerson } from "@/server/dal";
import { crossSite, formFields, seeOther } from "@/server/http";
import { getSession } from "@/server/session";

/**
 * "Who do you shop for?": add (name, age) | remove (id). A person's health needs and the rest of
 * "About you" are edited on their own page, with the same editors as the account holder's.
 */
export async function POST(request: NextRequest) {
  const blocked = crossSite(request);
  if (blocked) return blocked;
  const session = await getSession();
  if (!session) return seeOther("/sign-in");
  const f = await formFields(request);
  if (f.action === "remove") {
    const ok = typeof f.id === "string" && (await removePerson(session, f.id));
    return seeOther(ok ? "/profile?m=person_removed#people" : "/profile?e=person#people");
  }
  const r = await addPerson(session, f.name, { age: f.age });
  if (typeof r === "object") return seeOther(`/profile/people/${r.id}?m=person_added`);
  return seeOther(`/profile?e=${r === "full" ? "people_full" : r === "no_consent" ? "consent" : "person"}#people`);
}
