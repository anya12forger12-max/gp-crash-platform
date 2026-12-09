import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { adminStore, logout } from "./admin-store.js";
import { setAdminToken, setAdminUnauthorized } from "./api.js";
import { Gate } from "./route-guard.js";
import { AdminLogin, OverviewPage, ExposurePage, WithdrawalsPage, RiskFlagsPage, UsersPage, SupportTicketsPage, ConfigPage, BundlesPage, AuditPage, PersonalizationAnalyticsPage } from "./pages/pages.js";
import "@fontsource-variable/inter/wght.css";
import "@fontsource-variable/space-grotesk/wght.css";
import "@gp/ui/tokens.css";
import "@gp/ui/motion.css";
import "./styles.css";
import "@gp/ui/brand.css";

// The API module cannot import the store (cycle). Register the local logout
// once so any 401 from a privileged call immediately revokes UI authority.
setAdminUnauthorized(() => {
  adminStore.dispatch(logout());
  setAdminToken(null);
});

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
          <Route path="/personalization-analytics" element={<Gate><PersonalizationAnalyticsPage /></Gate>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </Provider>
  );
}

const el = document.getElementById("root");
if (!el) throw new Error("#root missing");
createRoot(el).render(<App />);
