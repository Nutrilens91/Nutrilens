import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { listCategories } from "@/server/catalogue";
import { requireStaff } from "@/server/session";
import { addCategory } from "../actions";

export const metadata: Metadata = { title: "Categories", robots: { index: false } };

/** Leaf categories decide which products are compared as alternatives (D7). Admin only. */
export default async function CategoriesPage() {
  const session = await requireStaff();
  if (session.role !== "admin") notFound();
  const categories = await listCategories();
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Categories</h1>
      <p className={s.lead}>Alternatives only come from the same category, so keep categories narrow (instant noodles, not &ldquo;food&rdquo;).</p>
      <section className={s.card}>
        <h2 className={s.cardTitle}>Add a category</h2>
        <ActionForm action={addCategory} submitLabel="Add category">
          <label className={f.field}>
            Id
            <input className={f.input} name="id" required pattern="[a-z0-9-]{2,60}" placeholder="e.g. custard-powder" />
          </label>
          <label className={f.field}>
            Name
            <input className={f.input} name="name" required maxLength={80} />
          </label>
          <label className={f.field}>
            Kind
            <select className={f.input} name="kind" required defaultValue="food">
              <option value="food">Food</option>
              <option value="drink">Drink</option>
            </select>
          </label>
        </ActionForm>
      </section>
      {categories.map((c) => (
        <div key={c.id} className={s.listItem}>
          <span>
            <span className={s.listTitle}>{c.name}</span>
            <br />
            <span className={s.listSub}>{c.id}</span>
          </span>
          <span className={s.listSub}>{c.kind}</span>
        </div>
      ))}
    </div>
  );
}
