import { createRoot } from "react-dom/client";
import { Provider, useSelector } from "react-redux";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { adminStore, type AdminRootState } from "./admin-store.js";
import { ADMIN_PAGES, can } from "./api.js";
import { AdminShell, AdminLogin, OverviewPage, ExposurePage, WithdrawalsPage, RiskFlagsPage, UsersPage, SupportTicketsPage, ConfigPage, BundlesPage, AuditPage } from "./pages/pages.js";
import "@gp/ui/tokens.css";
import "./styles.css";

/**
 * Route-level UI gate. The backend remains authoritative for RBAC, but a
 * privileged screen must not render for a role that cannot use it: the labels,
 * routes and prefilled API calls are themselves sensitive, and every forbidden
 * request pollutes the audit log. The role matrix is shared with the navigation
 * so a hidden link can never be reached by typing its URL.
 */
function Gate({ path, children }: { path: string; children: React.ReactNode }) {
  const role = useSelector((s: AdminRootState) => s.admin.role);
  if (!role) return <Navigate to="/login" replace />;
  const page = ADMIN_PAGES.find((p) => p.path === path);
  if (page && !can(page.roles, role)) return <Navigate to="/" replace />;
  return <AdminShell>{children}</AdminShell>;
}

function App() {
  return (
    <Provider store={adminStore}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<AdminLogin />} />
          <Route path="/" element={<Gate path="/"><OverviewPage /></Gate>} />
          <Route path="/exposure" element={<Gate path="/exposure"><ExposurePage /></Gate>} />
          <Route path="/withdrawals" element={<Gate path="/withdrawals"><WithdrawalsPage /></Gate>} />
          <Route path="/risk" element={<Gate path="/risk"><RiskFlagsPage /></Gate>} />
          <Route path="/users" element={<Gate path="/users"><UsersPage /></Gate>} />
          <Route path="/support" element={<Gate path="/support"><SupportTicketsPage /></Gate>} />
          <Route path="/config" element={<Gate path="/config"><ConfigPage /></Gate>} />
          <Route path="/bundles" element={<Gate path="/bundles"><BundlesPage /></Gate>} />
          <Route path="/audit" element={<Gate path="/audit"><AuditPage /></Gate>} />
        </Routes>
      </BrowserRouter>
    </Provider>
  );
}

const el = document.getElementById("root");
if (!el) throw new Error("#root missing");
createRoot(el).render(<App />);
