import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Sign out, with a confirmation step that works without JavaScript (UX audit 2026-11-28: the
 * header icon sat next to Notifications and signed out on one tap). The first button only opens
 * the disclosure; the form inside does the signing out. The service worker still clears saved
 * offline results first (sw-register watches every sign-out form).
 */
export function SignOutConfirm({ everywhere = false, quiet = false }: { everywhere?: boolean; /** A small link-like control, where signing out is not what the page is for (onboarding). */ quiet?: boolean }) {
  const label = everywhere ? "Sign out of all devices" : "Sign out";
  return (
    <details className={quiet ? s.confirmQuiet : s.confirm}>
      <summary className={s.confirmSummary}>{label}</summary>
      <div className={s.confirmBody}>
        <p>
          {everywhere
            ? "This signs you out here and on every other phone or computer where you're signed in."
            : "Sign out of NutriLens on this device? Results saved for offline use are deleted from it."}
        </p>
        <form method="post" action={everywhere ? "/api/auth/sign-out-all" : "/api/auth/sign-out"} className={f.row}>
          <button className={s.btn} type="submit">
            {everywhere ? "Yes, sign out everywhere" : "Yes, sign out"}
          </button>
        </form>
      </div>
    </details>
  );
}
