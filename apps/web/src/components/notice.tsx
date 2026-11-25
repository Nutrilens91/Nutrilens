import { errorMessage, noticeMessage } from "@/lib/messages";
import f from "./forms.module.css";

/** Shows the fixed message for ?e= (error) or ?m= (notice). */
export function Notice({ e, m }: { e?: string | string[]; m?: string | string[] }) {
  const err = errorMessage(e);
  const note = noticeMessage(m);
  if (err) {
    return (
      <p className={f.error} role="alert">
        {err}
      </p>
    );
  }
  if (note) {
    return (
      <p className={f.success} role="status">
        {note}
      </p>
    );
  }
  return null;
}
