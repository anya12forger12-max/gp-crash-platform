import { Suspense, type ReactNode } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { useSelector } from "react-redux";
import { Spinner } from "@gp/ui";
import type { RootState } from "./store.js";
import { AppShell } from "../components/app-shell.js";
import { LoginScreen, RegisterScreen } from "../features/auth/auth-screens.js";
import { SplashScreen } from "../features/auth/splash-screen.js";
import { HomeScreen } from "../features/lobby/home-screen.js";
import { CrashScreen } from "../features/crash/crash-screen.js";
import { WalletScreen } from "../features/wallet/wallet-screen.js";
import { SettingsScreen } from "../features/settings/settings-screen.js";
import { ReferralScreen } from "../features/referral/referral-screen.js";
import { FairnessScreen } from "../features/fairness/fairness-screen.js";
import { ResponsibleGamingScreen } from "../features/responsible-gaming/responsible-gaming-screen.js";

/** Shell, login and crash are eager; everything else is lazy per the spec. */
const NotReady = () => (
  <div className="grid min-h-[60vh] place-items-center text-[var(--text-muted)]">
    <Spinner size={28} />
  </div>
);

function RequireAuth({ children }: { children: ReactNode }) {
  const status = useSelector((s: RootState) => s.session.status);
  const location = useLocation();
  // "idle" is the pre-startup state: the splash must run the OTA check before
  // we can decide anything, so only a *resolved* anonymous session is bounced.
  if (status === "idle") return <SplashScreen />;
  if (status === "anonymous") {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}

export function AppRouter() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginScreen />} />
        <Route path="/register" element={<RegisterScreen />} />

        <Route
          path="*"
          element={
            <RequireAuth>
              <AppShell>
                <Suspense fallback={<NotReady />}>
                  <Routes>
                    <Route path="/" element={<HomeScreen />} />
                    <Route path="/crash" element={<CrashScreen />} />
                    <Route path="/wallet" element={<WalletScreen />} />
                    <Route path="/history" element={<NotReady />} />
                    <Route path="/profile" element={<NotReady />} />
                    <Route path="/settings" element={<SettingsScreen />} />
                    <Route path="/fairness" element={<FairnessScreen />} />
                    <Route path="/responsible-gaming" element={<ResponsibleGamingScreen />} />
                    <Route path="/vip" element={<NotReady />} />
                    <Route path="/referral" element={<ReferralScreen />} />
                    <Route path="/leaderboard" element={<NotReady />} />
                    <Route path="/wallet/deposit/crypto" element={<NotReady />} />
                    <Route path="/wallet/deposit/fiat" element={<NotReady />} />
                    <Route path="/wallet/withdraw" element={<NotReady />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </AppShell>
            </RequireAuth>
          }
        />
      </Routes>
    </BrowserRouter>
  );
}
