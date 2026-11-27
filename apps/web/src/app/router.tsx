import { Suspense, lazy, type ReactNode } from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { useSelector } from "react-redux";
import { Spinner } from "@gp/ui";
import type { RootState } from "./store.js";
import { AppShell } from "../components/app-shell.js";
import { LoginScreen, RegisterScreen } from "../features/auth/auth-screens.js";
import { SplashScreen } from "../features/auth/splash-screen.js";
import { PublicHome } from "../features/landing/landing-screen.js";
import { CrashScreen } from "../features/crash/crash-screen.js";
const AuthenticatedHome = lazy(() => import("../features/lobby/home-screen.js").then(m => ({ default: m.HomeScreen })));

/** Shell, login and crash are eager; everything else is lazy per the spec. */
const WalletScreen = lazy(() => import("../features/wallet/wallet-screen.js").then(m => ({ default: m.WalletScreen })));
const CryptoDepositScreen = lazy(() => import("../features/wallet/payments-screens.js").then(m => ({ default: m.CryptoDepositScreen })));
const FiatDepositScreen = lazy(() => import("../features/wallet/payments-screens.js").then(m => ({ default: m.FiatDepositScreen })));
const WithdrawScreen = lazy(() => import("../features/wallet/payments-screens.js").then(m => ({ default: m.WithdrawScreen })));
const PaymentStatusScreen = lazy(() => import("../features/wallet/payments-screens.js").then(m => ({ default: m.PaymentStatusScreen })));
const HistoryScreen = lazy(() => import("../features/history/history-screen.js").then(m => ({ default: m.HistoryScreen })));
const HistoryDetailScreen = lazy(() => import("../features/history/history-screen.js").then(m => ({ default: m.HistoryDetailScreen })));
const ProfileScreen = lazy(() => import("../features/profile/profile-screen.js").then(m => ({ default: m.ProfileScreen })));
const VipScreen = lazy(() => import("../features/vip/vip-screen.js").then(m => ({ default: m.VipScreen })));
const LeaderboardScreen = lazy(() => import("../features/leaderboard/leaderboard-screen.js").then(m => ({ default: m.LeaderboardScreen })));
const SettingsScreen = lazy(() => import("../features/settings/settings-screen.js").then(m => ({ default: m.SettingsScreen })));
const ReferralScreen = lazy(() => import("../features/referral/referral-screen.js").then(m => ({ default: m.ReferralScreen })));
const FairnessScreen = lazy(() => import("../features/fairness/fairness-screen.js").then(m => ({ default: m.FairnessScreen })));
const SocialHubScreen = lazy(() => import("../features/social/social-hub-screen.js").then(m => ({ default: m.SocialHubScreen })));
const RoomsScreen = lazy(() => import("../features/social/rooms-screen.js").then(m => ({ default: m.RoomsScreen })));
const ChatRoomScreen = lazy(() => import("../features/social/chat-room-screen.js").then(m => ({ default: m.ChatRoomScreen })));
const TournamentsScreen = lazy(() => import("../features/social/tournaments-screen.js").then(m => ({ default: m.TournamentsScreen })));
const ResponsibleGamingScreen = lazy(() => import("../features/responsible-gaming/responsible-gaming-screen.js").then(m => ({ default: m.ResponsibleGamingScreen })));

const RouletteScreen = lazy(() => import("../features/roulette/roulette-screen.js").then(m => ({ default: m.RouletteScreen })));
const BlackjackScreen = lazy(() => import("../features/blackjack/blackjack-screen.js").then(m => ({ default: m.BlackjackScreen })));
const PokerScreen = lazy(() => import("../features/poker/poker-screen.js").then(m => ({ default: m.PokerScreen })));
const NotificationsScreen = lazy(() => import("../features/notifications/notifications-screen.js").then(m => ({ default: m.NotificationsScreen })));
const SlotScreen = lazy(() => import("../features/slot/slot-screen.js").then(m => ({ default: m.SlotScreen })));
const TermsOfServiceScreen = lazy(() => import("../features/legal/terms-of-service-screen.js").then(m => ({ default: m.TermsOfServiceScreen })));
const PrivacyPolicyScreen = lazy(() => import("../features/legal/privacy-policy-screen.js").then(m => ({ default: m.PrivacyPolicyScreen })));
const LegalDisclaimerScreen = lazy(() => import("../features/legal/legal-disclaimer-screen.js").then(m => ({ default: m.LegalDisclaimerScreen })));
const IntellectualPropertyPolicyScreen = lazy(() => import("../features/legal/intellectual-property-screen.js").then(m => ({ default: m.IntellectualPropertyPolicyScreen })));
const AgeVerificationPolicyScreen = lazy(() => import("../features/legal/age-verification-policy-screen.js").then(m => ({ default: m.AgeVerificationPolicyScreen })));
const RefundCancellationScreen = lazy(() => import("../features/legal/refund-cancellation-screen.js").then(m => ({ default: m.RefundCancellationPolicyScreen })));

const NotReady = () => (
  <div className="grid min-h-[60vh] place-items-center text-[var(--text-muted)]">
    <Spinner size={28} />
  </div>
);

function RequireAuth({ children }: { children: ReactNode }) {
  const status = useSelector((s: RootState) => s.session.status);
  const location = useLocation();
  if (status === "idle") return <SplashScreen />;
  if (status === "anonymous") {
    return <Navigate to="/login" replace state={{ from: `${location.pathname}${location.search}${location.hash}` }} />;
  }
  return <>{children}</>;
}

export function AppRouter() {
  return (
    <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      {/* One boundary around all routes: lazy legal pages are siblings of the
          authenticated shell and previously had no Suspense at all. */}
      <Suspense fallback={<NotReady />}>
        <Routes>
          <Route path="/login" element={<LoginScreen />} />
          <Route path="/register" element={<RegisterScreen />} />
          <Route path="/" element={<PublicHome />} />
          {/* Legal surfaces are public: the landing page and pre-auth gate must be
              able to show them without tripping the session gate. */}
          <Route path="/legal/terms" element={<TermsOfServiceScreen />} />
          <Route path="/legal/privacy" element={<PrivacyPolicyScreen />} />
          <Route path="/legal/disclaimer" element={<LegalDisclaimerScreen />} />
          <Route path="/legal/intellectual-property" element={<IntellectualPropertyPolicyScreen />} />
          <Route path="/legal/age-verification" element={<AgeVerificationPolicyScreen />} />
          <Route path="/legal/refund-cancellation" element={<RefundCancellationScreen />} />

          <Route
            path="*"
            element={
              <RequireAuth>
                <AppShell>
                  <Routes>
                    <Route path="/lobby" element={<AuthenticatedHome />} />
                    <Route path="/crash" element={<CrashScreen />} />
                    <Route path="/roulette" element={<RouletteScreen />} />
                    {/* the lobby links every non-crash game to /games/<code>; roulette
                        used to land on the catch-all and bounce back home */}
                    <Route path="/games/roulette" element={<RouletteScreen />} />
                    <Route path="/blackjack" element={<BlackjackScreen />} />
                    <Route path="/games/blackjack" element={<BlackjackScreen />} />
                    <Route path="/poker" element={<PokerScreen />} />
                    <Route path="/games/poker" element={<PokerScreen />} />
                    <Route path="/slot" element={<SlotScreen />} />
                    <Route path="/games/slot" element={<SlotScreen />} />
                    <Route path="/notifications" element={<NotificationsScreen />} />
                    <Route path="/wallet" element={<WalletScreen />} />
                    <Route path="/history" element={<HistoryScreen />} />
                    <Route path="/history/:betId" element={<HistoryDetailScreen />} />
                    <Route path="/profile" element={<ProfileScreen />} />
                    <Route path="/settings" element={<SettingsScreen />} />
                    <Route path="/fairness" element={<FairnessScreen />} />
                    <Route path="/fairness/verify/:roundId?" element={<FairnessScreen />} />
                    <Route path="/responsible-gaming" element={<ResponsibleGamingScreen />} />

                    <Route path="/vip" element={<VipScreen />} />
                    <Route path="/referral" element={<ReferralScreen />} />
                    <Route path="/leaderboard" element={<LeaderboardScreen />} />
                    <Route path="/social" element={<SocialHubScreen />} />
                    <Route path="/rooms" element={<RoomsScreen />} />
                    <Route path="/chat/:roomId" element={<ChatRoomScreen />} />
                    <Route path="/tournaments" element={<TournamentsScreen />} />
                    <Route path="/wallet/deposit/crypto" element={<CryptoDepositScreen />} />
                    <Route path="/wallet/deposit/fiat" element={<FiatDepositScreen />} />
                    <Route path="/wallet/withdraw" element={<WithdrawScreen />} />
                    <Route path="/payments/:id" element={<PaymentStatusScreen />} />
                    {/* `/` is the public Vegas landing page; signed-in visitors
                        belong in the authenticated lobby instead. */}
                    <Route path="*" element={<Navigate to="/lobby" replace />} />
                  </Routes>
                </AppShell>
              </RequireAuth>
            }
          />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
