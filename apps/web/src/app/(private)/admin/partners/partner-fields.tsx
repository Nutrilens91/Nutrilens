import f from "@/components/forms.module.css";

/** Fields shared by the "add partner" and "edit partner" forms. */
export function PartnerFields({ initial }: { initial?: { id: string; name: string; website: string; disclosure: string; active: boolean } }) {
  return (
    <>
      {!initial && (
        <label className={f.field}>
          Id
          <input className={f.input} name="id" required pattern="[a-z0-9\-]{2,40}" placeholder="e.g. shoprite-ng" />
          <span className={f.hint}>Lower-case letters, digits and dashes. Used in the price CSV; it can&apos;t be changed later.</span>
        </label>
      )}
      <label className={f.field}>
        Name
        <input className={f.input} name="name" required maxLength={80} defaultValue={initial?.name} />
      </label>
      <label className={f.field}>
        Website
        <input className={f.input} name="website" type="url" required placeholder="https://shop.example.ng" defaultValue={initial?.website} />
        <span className={f.hint}>Offer links must be https on this site (or one of its subdomains).</span>
      </label>
      <label className={f.field}>
        Disclosure
        <textarea className={f.input} name="disclosure" required minLength={10} maxLength={500} rows={3} defaultValue={initial?.disclosure} />
        <span className={f.hint}>Shown to shoppers before they leave NutriLens, e.g. &ldquo;NutriLens has a paid partnership with this shop.&rdquo;</span>
      </label>
      <label className={f.check}>
        <input type="checkbox" name="active" value="yes" defaultChecked={initial ? initial.active : true} />
        <span className={f.checkText}>Active (offers from inactive partners are hidden at once)</span>
      </label>
    </>
  );
}
