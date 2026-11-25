import { AdminNav } from "@/components/admin-nav";
import { requireStaff } from "@/server/session";

/** Every /admin page: reviewer or admin, with fresh two-step verification (S5). */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await requireStaff();
  return (
    <>
      <AdminNav role={session.role} />
      {children}
    </>
  );
}
