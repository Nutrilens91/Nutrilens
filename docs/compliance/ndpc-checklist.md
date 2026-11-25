# NDPC and legal checklist

**DRAFT: for counsel to confirm, amend and mark each item. Not legal advice.** Thresholds,
fees and deadlines must be checked against the current NDPA 2023, the GAID 2025 and NDPC
notices at the time of filing. Sign-off is recorded on `/admin/launch` (gates "NDPC steps" and
"Legal review").

Status: ☐ to do · ☑ done · N/A (counsel decides)

## Registration and roles

- [ ] Decide whether NutriLens is a data controller/processor "of major importance" (thresholds
      on the number of data subjects within 6 months, and processing of sensitive data). Health
      data makes this likely. [counsel]
- [ ] Register with the NDPC if required, and pay the applicable fee. Evidence: [certificate no.]
- [ ] Appoint a Data Protection Officer and publish contact details in the privacy policy.
- [ ] Engage a licensed Data Protection Compliance Organisation (DPCO) if required for audits.
- [ ] Calendar the annual compliance audit return filing (if applicable).

## Documents

- [ ] DPIA completed and signed off ([dpia.md](dpia.md)).
- [ ] Privacy policy final and live at `/privacy`: lawful bases, sensitive data, processors,
      transfers, retention (including 30-day backups), rights, DPO, complaints to the NDPC.
- [ ] Terms of use final at `/terms`; includes "not medical advice" and anti-scraping terms.
- [ ] Affiliate disclosure final at `/disclosure` (FCCPA 2018 and advertising rules).
- [ ] Records of processing activities (the DPIA inventory can serve as the base).
- [ ] Data processing agreements signed with each processor in the DPIA list.
- [ ] Cross-border transfer basis documented for each processor outside Nigeria.

## Consent and rights (verify in the app)

- [ ] Health-data consent is explicit, unticked by default, versioned and withdrawable
      (`consents` table; withdrawal deletes the health profile).
- [ ] 18+ confirmation before any health data is collected.
- [ ] Access and portability: JSON export and log CSV work for a test account.
- [ ] Erasure: account deletion removes rows and photo files; health-data deletion also removes
      derived results (built 2026-11-17, finding F-01: results become general ratings; verify on a
      test account).
- [ ] Requests by email to the DPO are answered within the statutory period; log them in a
      request register [where].

## Security and breaches

- [ ] Penetration test done; no open critical/high findings ([../security/findings.md](../security/findings.md)).
- [ ] Breach response procedure written and owners named:
      1. Contain; preserve logs (audit log, hosting logs).
      2. Assess within 24 h whether personal data was affected and what (health data = high risk).
      3. **Notify the NDPC within 72 hours** of becoming aware, where required.
      4. Inform affected people without undue delay where there is high risk (plain language,
         what happened, what we did, what they can do).
      5. Record every breach, even unreported ones, in a breach register [where].
- [ ] Staff with database or admin access have signed confidentiality terms; quarterly access
      review scheduled (plan loophole P7).

## Other legal review (gate "Legal review")

- [ ] FCCPA 2018: affiliate disclosure, no misleading health claims, partner offers can't change
      ratings (enforced in code and tested).
- [ ] Open Food Facts data: ODbL attribution shown on product pages that use it; share-alike
      obligations for any database derived from OFF data assessed.
- [ ] Health-claim wording reviewed against NAFDAC rules where relevant.
- [ ] Trademark check of the "NutriLens" name in Nigeria.

## Sign-off

| Item | Counsel | Date | Evidence |
| --- | --- | --- | --- |
| NDPC steps complete | | | |
| Legal review complete | | | |
