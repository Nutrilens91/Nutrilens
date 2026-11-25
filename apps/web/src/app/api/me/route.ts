import { getMe, getMyNeeds } from "@/server/dal";
import { json } from "@/server/http";
import { getSession } from "@/server/session";

/** Personal API: always `private, no-store` (W1). 401 without a session. */
export async function GET() {
  const session = await getSession();
  const me = session ? await getMe(session) : null;
  if (!session || !me) return json({ error: "unauthenticated" }, 401);
  return json({
    id: me.id,
    email: me.email,
    phone: me.phone,
    role: me.role,
    onboarded: me.onboarded,
    consent: me.consent.active,
    needs: await getMyNeeds(session),
  });
}
