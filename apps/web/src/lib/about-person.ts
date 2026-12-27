/**
 * The rules engine writes its reasons to the reader ("Your health profile says you have a peanut
 * allergy. … it isn't suitable for you."). On a result for someone the account shops for, the
 * reader is not that person: the same sentence is then said about them, by name.
 *
 * Only the wording changes, where it is shown. The rules' own text, and what is stored with a
 * scan, stay as they are. "Your doctor" and the like are left alone: they still read correctly.
 */
export function aboutPerson(text: string, who: string | null | undefined): string {
  const name = who?.trim();
  if (!name) return text;
  return text
    .replace(/\bYour health profile says you (have|avoid)\b/g, `${name}'s health profile says they $1`)
    .replace(/\bYour health profile\b/g, `${name}'s health profile`)
    .replace(/\bPart of your health profile\b/g, `Part of ${name}'s health profile`)
    .replace(/\b(for|with) you\b/g, `$1 ${name}`)
    .replace(/\byour (allergies and things you avoid)\b/g, `${name}'s allergies and things they avoid`)
    .replace(/\byour (allergies|needs|profile)\b/g, `${name}'s $1`);
}
