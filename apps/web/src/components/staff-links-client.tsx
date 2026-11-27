"use client";

import { useEffect, useState } from "react";
import { useSignedIn } from "./signed-in";
import { StaffProductLinks } from "./staff-links";

/**
 * Staff shortcuts on the public product page (F2). Public pages never read the session on the
 * server (W2), so a signed-in browser asks /api/me for its role after loading. Guests never ask,
 * and nothing shows until the answer is "reviewer" or "admin".
 */
export function StaffProductLinksClient({ productId }: { productId: string }) {
  const signedIn = useSignedIn();
  const [staff, setStaff] = useState(false);
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    fetch("/api/me", { credentials: "same-origin", headers: { accept: "application/json" } })
      .then((r) => (r.ok ? r.json() : null))
      .then((me: { role?: string } | null) => {
        if (live && (me?.role === "admin" || me?.role === "reviewer")) setStaff(true);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [signedIn]);
  return staff ? <StaffProductLinks productId={productId} /> : null;
}
