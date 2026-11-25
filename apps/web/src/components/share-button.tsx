"use client";

import { useState } from "react";
import s from "./ui.module.css";

/**
 * Shares the PUBLIC product page (general rating only), never the personal result (W2):
 * a shared link must not reveal anyone's health needs.
 */
export function ShareButton({ productId, title }: { productId: string; title: string }) {
  const [done, setDone] = useState("");
  async function share() {
    const url = `${location.origin}/p/${encodeURIComponent(productId)}`;
    try {
      if (navigator.share) {
        await navigator.share({ title, text: `${title} on NutriLens`, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setDone("Link copied");
    } catch {
      /* cancelled */
    }
  }
  return (
    <span>
      <button type="button" className={s.btnSecondary} onClick={() => void share()}>
        Share product
      </button>{" "}
      <span role="status" className={s.note}>
        {done}
      </span>
    </span>
  );
}
