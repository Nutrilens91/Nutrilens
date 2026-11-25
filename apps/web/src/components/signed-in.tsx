"use client";

import { useSyncExternalStore } from "react";
import { SCOPE_COOKIE } from "@/lib/sw-policy";

/**
 * Public pages never read the session on the server (loophole W2: they're the same for
 * everyone). The offline-scope cookie is readable by our scripts and only set on signed-in
 * responses, so the browser can tell, after loading, whether someone is signed in and swap guest
 * links and "sign in" copy for the signed-in ones (Retest 1 P4-03). It identifies nobody; the
 * server still checks the session on every private page.
 */
function signedIn(): boolean {
  try {
    return document.cookie.split(/;\s*/).some((c) => c.startsWith(`${SCOPE_COOKIE}=`) && c.length > SCOPE_COOKIE.length + 1);
  } catch {
    return false;
  }
}

const subscribe = () => () => {};

/** True once hydrated in a browser with a session; false on the server and for guests. */
export function useSignedIn(): boolean {
  return useSyncExternalStore(subscribe, signedIn, () => false);
}

/** Renders `user` for a signed-in person, `guest` otherwise (and in the server HTML). */
export function SignedInSwitch({ guest, user }: { guest: React.ReactNode; user: React.ReactNode }) {
  return <>{useSignedIn() ? user : guest}</>;
}
