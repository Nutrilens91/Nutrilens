"use client";

import { useEffect, useState } from "react";
import s from "@/components/ui.module.css";
import { formatSavedAt, pageStatus, savedResults, type SavedItem } from "@/lib/sw-client";

/** Saved results of the signed-in session, as listed by the service worker. */
export function SavedResultsList() {
  const [items, setItems] = useState<SavedItem[] | null>(null);

  useEffect(() => {
    let live = true;
    void savedResults().then((list) => {
      if (live) setItems(list);
    });
    return () => {
      live = false;
    };
  }, []);

  if (items === null) return <p className={s.lead}>Looking for saved results…</p>;
  if (items.length === 0) {
    return <p className={s.lead}>None yet. Results you open while signed in are kept here for 7 days, so you can read them without a connection.</p>;
  }
  return (
    <ul className={s.plainList} aria-label="Saved results">
      {items.map((it) => (
        <li key={it.url} className={s.listForm}>
          {/* A full page load (not a client-side transition) so the service worker answers it from its cache. */}
          <a className={s.listItem} href={it.url}>
            <span>
              <span className={s.listTitle}>{it.title.replace(/ · NutriLens$/, "") || "Saved result"}</span>
              <br />
              <span className={s.listSub}>Saved {formatSavedAt(it.storedAt)}</span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** "Try again" reloads the page that was asked for (this page stands in for it). */
export function OfflineActions() {
  const [target, setTarget] = useState<string | null>(null);

  useEffect(() => {
    void pageStatus().then((st) => {
      if (!st?.url) return;
      const u = new URL(st.url);
      if (u.origin === location.origin && u.pathname !== "/offline") setTarget(u.pathname + u.search);
    });
  }, []);

  function retry() {
    if (target && location.pathname + location.search !== target) location.assign(target);
    else location.reload();
  }

  return (
    <div className={s.row3}>
      <button type="button" className={s.btn} onClick={retry}>
        Try again
      </button>
      <a className={s.btnSecondary} href="/home">
        Go to home
      </a>
    </div>
  );
}
