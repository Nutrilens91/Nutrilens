import type { Metadata } from "next";
import s from "@/components/ui.module.css";
import { OfflineActions, SavedResultsList } from "./saved-results";

export const metadata: Metadata = { title: "You're offline", robots: { index: false } };

/**
 * Offline fallback (Phase 7). The service worker stores this page when it installs and shows
 * it for any page that can't load without a connection. It reads no cookies or session on the
 * server, so the stored copy is the same for everyone; the list of saved results is filled in
 * on the device, from the signed-in session's own cache.
 */
export default function OfflinePage() {
  return (
    <main id="main" className={s.pageNarrow}>
      <p className={s.kicker}>NutriLens</p>
      <h1 className={s.h1}>You&apos;re offline</h1>
      <p className={s.lead}>
        This page needs a connection. Check your mobile data or Wi-Fi, then try again. Anything you log while offline is kept on this phone and sent
        when you&apos;re back.
      </p>
      <OfflineActions />
      <section className={s.stack} aria-labelledby="saved-heading">
        <h2 id="saved-heading" className={s.cardTitle}>
          Results saved on this device
        </h2>
        <SavedResultsList />
      </section>
      <p className={s.note}>Saved results are deleted when you sign out, and after 7 days.</p>
    </main>
  );
}
