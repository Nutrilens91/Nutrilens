"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Search box (F7, B5). A plain GET form, so it works without JavaScript; with JavaScript the
 * results update as you type (debounced) without a full reload.
 */
export function SearchForm({
  q,
  category,
  categories,
  action,
  foreign = false,
}: {
  q: string;
  category: string;
  categories: { id: string; name: string }[];
  action?: string;
  /** Include products not sold in Nigeria (fix plan P1-01: opt-in, kept while typing). */
  foreign?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [value, setValue] = useState(q);
  const [cat, setCat] = useState(category);
  const [pending, start] = useTransition();
  const first = useRef(true);
  const target = action ?? pathname;

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (target !== pathname) return;
    const t = window.setTimeout(() => {
      const sp = new URLSearchParams();
      if (value.trim()) sp.set("q", value.trim());
      if (cat) sp.set("category", cat);
      if (foreign) sp.set("foreign", "1");
      const qs = sp.toString();
      start(() => router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
    }, 300);
    return () => window.clearTimeout(t);
  }, [value, cat, pathname, router, target, foreign]);

  return (
    <form role="search" method="get" action={target} className={s.searchBar}>
      {foreign && <input type="hidden" name="foreign" value="1" />}
      <div className={s.searchRow}>
        <label className="visually-hidden" htmlFor="q">
          Search products
        </label>
        <input
          id="q"
          name="q"
          type="search"
          className={f.input}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Name, brand or barcode"
          maxLength={80}
          autoComplete="off"
          enterKeyHint="search"
        />
        <button className={s.btn} type="submit">
          Search
        </button>
      </div>
      {/* "All categories" names the filter; the label is for screen readers. */}
      <label className="visually-hidden" htmlFor="search-category">
        Category
      </label>
      <select id="search-category" name="category" className={f.input} value={cat} onChange={(e) => setCat(e.target.value)}>
        <option value="">All categories</option>
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
      <span className="visually-hidden" role="status">
        {pending ? "Searching…" : ""}
      </span>
    </form>
  );
}
