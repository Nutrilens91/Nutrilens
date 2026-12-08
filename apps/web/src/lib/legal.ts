/**
 * Status of the public legal pages (/privacy, /terms, /disclosure).
 *
 * While a document is "draft", its page shows a "Draft — under legal review" notice and the
 * matching launch gate stays NOT MET even if someone records a sign-off. When counsel has
 * approved the final text, replace the page content, set `status: "final"`, bump `version`
 * and record the sign-off on /admin/launch.
 *
 * Pure data: imported by public pages and by the launch-gate checker (also from the CLI).
 */

export type LegalDocId = "privacy" | "terms" | "disclosure";

export interface LegalDoc {
  id: LegalDocId;
  path: `/${string}`;
  title: string;
  status: "draft" | "final";
  /** Shown on the page. The privacy policy version should match the consent policy version once final. */
  version: string;
  lastUpdated: string;
}

export const LEGAL_DOCS: Record<LegalDocId, LegalDoc> = {
  privacy: { id: "privacy", path: "/privacy", title: "Privacy policy", status: "draft", version: "draft-2026-11-16", lastUpdated: "2026-12-05" },
  terms: { id: "terms", path: "/terms", title: "Terms of use", status: "draft", version: "draft-2026-11-16", lastUpdated: "2026-11-16" },
  disclosure: { id: "disclosure", path: "/disclosure", title: "Partner and affiliate disclosure", status: "draft", version: "draft-2026-11-16", lastUpdated: "2026-11-16" },
};

export const isDraft = (id: LegalDocId) => LEGAL_DOCS[id].status === "draft";
