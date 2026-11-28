import type { ReactNode } from "react";
import { Link, Navigate, useLocation } from "react-router-dom";
import { useSelector } from "react-redux";
import { LockKeyhole } from "lucide-react";
import { can, ADMIN_PAGES } from "./api.js";
import { AdminShell } from "./pages/pages.js";
import type { AdminRootState } from "./admin-store.js";

export function Forbidden() {
  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <span aria-hidden className="grid h-16 w-16 place-items-center rounded-2xl bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] text-[var(--danger)]">
        <LockKeyhole size={30} />
      </span>
      <h1 className="font-display text-2xl font-extrabold">Access denied</h1>
      <p className="text-[var(--text-sm)] text-[var(--text-muted)]">
        Your admin role does not include this area. If you believe this is a mistake, ask a superadmin to review the role matrix.
      </p>
      <Link className="inline-flex min-h-[var(--tap-min)] items-center justify-center rounded-lg bg-brand px-5 py-3 font-bold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]" to="/">
        Back to overview
      </Link>
    </main>
  );
}

/** Guards typed URLs, not just nav links: hiding a link is not access control. */
export function Gate({ children }: { children: ReactNode }) {
  const role = useSelector((s: AdminRootState) => s.admin.role);
  const location = useLocation();
  if (!role) return <Navigate to="/login" replace />;
  const page = ADMIN_PAGES.find((p) => p.path === location.pathname);
  if (page && !can([...page.roles], role)) return <Forbidden />;
  return <AdminShell>{children}</AdminShell>;
}
