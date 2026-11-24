import { createRoot } from "react-dom/client";
import { Provider, useSelector } from "react-redux";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { adminStore, type AdminRootState } from "./admin-store.js";
import { AdminShell, AdminLogin, OverviewPage, ExposurePage, WithdrawalsPage, RiskFlagsPage, UsersPage, SupportTicketsPage, ConfigPage, BundlesPage, AuditPage } from "./pages/pages.js";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/space-grotesk/wght.css";
import "@gp/ui/tokens.css";
import "./styles.css";

function Gate({ children }: { children: React.ReactNode }) {
  const role = useSelector((s: AdminRootState) => s.admin.role);
  if (!role) return <Navigate to="/login" replace />;
  return <AdminShell>{children}</AdminShell>;
}

function App() {
  return (
    <Provider store={adminStore}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<AdminLogin />} />
          <Route path="/" element={<Gate><OverviewPage /></Gate>} />
          <Route path="/exposure" element={<Gate><ExposurePage /></Gate>} />
          <Route path="/withdrawals" element={<Gate><WithdrawalsPage /></Gate>} />
          <Route path="/risk" element={<Gate><RiskFlagsPage /></Gate>} />
          <Route path="/users" element={<Gate><UsersPage /></Gate>} />
          <Route path="/support" element={<Gate><SupportTicketsPage /></Gate>} />
          <Route path="/config" element={<Gate><ConfigPage /></Gate>} />
          <Route path="/bundles" element={<Gate><BundlesPage /></Gate>} />
          <Route path="/audit" element={<Gate><AuditPage /></Gate>} />
        </Routes>
      </BrowserRouter>
    </Provider>
  );
}

const el = document.getElementById("root");
if (!el) throw new Error("#root missing");
createRoot(el).render(<App />);
