"use client";

import { AppHeader } from "./app-header";
import { AppNav } from "./app-nav";
import { PublicBar } from "./public-bar";
import shell from "./shell.module.css";
import { useSignedIn } from "./signed-in";
import s from "./ui.module.css";

/**
 * Frame for public pages that signed-in people also use (Compare, Rules, Help). UX audit
 * 2026-11-28: they showed the public bar even when signed in, so the tab bar disappeared.
 *
 * Public pages never read the session on the server (loophole W2), so the server HTML is always
 * the guest frame. In the browser, the signed-in cookie switch (useSignedIn) swaps in the app's
 * top bar and tab bar. `children` keeps the same place in the tree either way, so the page
 * content isn't rebuilt when the frame changes. The staff link and unread count need the
 * session, so they only appear on private pages.
 */
export function SignedInFrame({ children }: { children: React.ReactNode }) {
  const signedIn = useSignedIn();
  return (
    <div className={signedIn ? shell.shell : undefined}>
      {signedIn ? <AppHeader /> : null}
      {signedIn ? <AppNav role="user" /> : null}
      <main id="main" className={signedIn ? shell.main : undefined} tabIndex={-1}>
        <div className={s.page}>
          {signedIn ? null : <PublicBar />}
          {children}
        </div>
      </main>
    </div>
  );
}
