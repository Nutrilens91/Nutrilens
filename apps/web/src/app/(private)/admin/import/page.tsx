import type { Metadata } from "next";
import { ActionForm } from "@/components/action-form";
import f from "@/components/forms.module.css";
import s from "@/components/ui.module.css";
import { requireStaff } from "@/server/session";
import { importCsv } from "../actions";

export const metadata: Metadata = { title: "Import products", robots: { index: false } };

const HEADER =
  "barcode,name,brand,category,kind,pack_size,ingredients,may_contain,basis,serving_size,energy_kcal,energy_kj,fat,saturates,sugars,salt,sodium,carbs,protein,fibre";

/** Seeding sprint (D8): bulk-add products from a spreadsheet. Each waits for a second reviewer. */
export default async function ImportPage() {
  await requireStaff();
  return (
    <div className={s.page}>
      <h1 className={s.h1}>Import products</h1>
      <p className={s.lead}>
        Upload a CSV saved from a spreadsheet, up to 500 rows. Every row becomes a new product marked &ldquo;to verify&rdquo;, so a second
        reviewer must approve each one before it appears. Barcodes we already have are skipped.
      </p>
      <section className={s.card}>
        <h2 className={s.cardTitle}>Columns</h2>
        <p className={`${s.note} ${s.mono}`}>{HEADER}</p>
        <p className={s.note}>
          Required: name, brand, category (an id from Categories), kind (food or drink), basis (100g, 100ml or serving). Enter values as
          printed; kJ, sodium and per-serving values are converted.
        </p>
      </section>
      <ActionForm action={importCsv} submitLabel="Import">
        <label className={f.field}>
          CSV file
          <input className={f.input} type="file" name="file" accept=".csv,text/csv" />
        </label>
        <label className={f.field}>
          Or paste CSV
          <textarea className={f.input} name="csv" rows={6} />
        </label>
      </ActionForm>
    </div>
  );
}
