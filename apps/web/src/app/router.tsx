import { Suspense, lazy, type ReactNode } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AppShell } from "../components/app-shell.js";
import {
  LoginScreen,
  RegisterScreen,
  ForgotPasswordScreen,
  GuestOnly,
  RequireAuth,
} from "../features/auth/auth-screens.js";
export { GuestOnly, RequireAuth, authReturnPath } from "../features/auth/auth-screens.js";
import { UpdateGate } from "../features/auth/update-gate.js";
import { PublicHome } from "../features/landing/landing-screen.js";
import { TransitionEngine, RouteStage } from "../components/transition/transition-engine.js";
import { RouteSkeleton } from "../components/loading/loader.js";
import { MotionPage } from "../motion/index.js";

/** Shell, login and the public landing are eager; game surfaces are lazy. */
// PixiJS is only needed on /crash. Keeping this lazy removes the renderer and
// chat panels from every other route's startup work.
const CrashScreen = lazy(() => import("../features/crash/crash-screen.js").then(m => ({ default: m.CrashScreen })));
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
const ProgressionScreen = lazy(() => import("../features/progression/progression-screen.js").then(m => ({ default: m.ProgressionScreen })));
const SettingsScreen = lazy(() => import("../features/settings/settings-screen.js").then(m => ({ default: m.SettingsScreen })));
const ReferralScreen = lazy(() => import("../features/referral/referral-screen.js").then(m => ({ default: m.ReferralScreen })));
const FairnessScreen = lazy(() => import("../features/fairness/fairness-screen.js").then(m => ({ default: m.FairnessScreen })));
const ResponsibleGamingScreen = lazy(() => import("../features/responsible-gaming/responsible-gaming-screen.js").then(m => ({ default: m.ResponsibleGamingScreen })));
const SupportScreen = lazy(() => import("../features/support/support-screen.js").then(m => ({ default: m.SupportScreen })));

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
const RefundCancellationPolicyScreen = lazy(() => import("../features/legal/refund-cancellation-screen.js").then(m => ({ default: m.RefundCancellationPolicyScreen })));

/** Phase 18: authenticated command, discovery, rewards and local preview. */
const CommandCenterScreen = lazy(() => import("../features/command/command-center-screen.js").then(m => ({ default: m.CommandCenterScreen })));
const DiscoverScreen = lazy(() => import("../features/discover/discover-screen.js").then(m => ({ default: m.DiscoverScreen })));
const RewardsScreen = lazy(() => import("../features/rewards/rewards-screen.js").then(m => ({ default: m.RewardsScreen })));
const PromotionsScreen = lazy(() => import("../features/promotions/promotions-screen.js").then(m => ({ default: m.PromotionsScreen })));
/** Explicitly local-only preview, never a sync claim. */
const PersonalizationCenter = lazy(() => import("../features/personalization/personalization-center.js").then(m => ({ default: m.PersonalizationCenter })));

const NotReady = () => <RouteSkeleton />;

/** Public screens get the same entry choreography as authenticated pages. */
const page = (node: ReactNode) => <MotionPage className="min-h-full">{node}</MotionPage>;

export function AppRouter() {
  return (
    <BrowserRouter>
      {/* Every entry point -- /login, /register, legal pages, deep links --
          passes the same mandatory-update decision. Keeping the gate inside
          the splash let a deep link to /login establish a session on a build
          the OTA service had marked mandatory. */}
      <UpdateGate>
        <TransitionEngine>
          <RouteStage>
            <Routes>
              <Route path="/login" element={page(<GuestOnly><LoginScreen /></GuestOnly>)} />
              <Route path="/register" element={page(<GuestOnly><RegisterScreen /></GuestOnly>)} />
              <Route path="/forgot" element={page(<GuestOnly><ForgotPasswordScreen /></GuestOnly>)} />
              {/* The public hero owns its own static LCP paint; a motion wrapper here
                  would add main-thread work before the first interaction. */}
              <Route path="/" element={<PublicHome />} />
        {/* Informational pages must be reachable before sign-in. The old landing
            links pointed at auth-gated routes and bounced to /login. */}
        <Route
          path="/support"
          element={
            <AppShell>
              <Suspense fallback={<NotReady />}>
                <SupportScreen />
              </Suspense>
            </AppShell>
          }
        />
        {/* legal surfaces are public: the landing page and pre-auth gate must be
            able to show them without tripping the session gate */}
                <Route path="/legal/terms" element={page(<TermsOfServiceScreen />)} />
        <Route path="/legal/privacy" element={page(<PrivacyPolicyScreen />)} />
        <Route path="/legal/disclaimer" element={page(<LegalDisclaimerScreen />)} />
        <Route path="/legal/intellectual-property" element={page(<IntellectualPropertyPolicyScreen />)} />
        <Route path="/legal/age-verification" element={page(<AgeVerificationPolicyScreen />)} />
        <Route path="/legal/refunds" element={page(<RefundCancellationPolicyScreen />)} />

        <Route
          path="*"
          element={
            <RequireAuth>
              <AppShell>
                <Suspense fallback={<NotReady />}>
                  <Routes>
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
                    <Route path="/progression" element={<ProgressionScreen />} />
                    <Route path="/command" element={<CommandCenterScreen />} />
                    <Route path="/discover" element={<DiscoverScreen />} />
                    <Route path="/favorites" element={<DiscoverScreen favoritesOnly />} />
                    <Route path="/personalization" element={<PersonalizationCenter />} />
                    <Route path="/rewards" element={<RewardsScreen />} />
                    <Route path="/promotions" element={<PromotionsScreen />} />
                    <Route path="/wallet/deposit/crypto" element={<CryptoDepositScreen />} />
                    <Route path="/wallet/deposit/fiat" element={<FiatDepositScreen />} />
                    <Route path="/wallet/withdraw" element={<WithdrawScreen />} />
                    <Route path="/payments/:id" element={<PaymentStatusScreen />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
                </Suspense>
              </AppShell>
            </RequireAuth>
          }
        />
            </Routes>
          </RouteStage>
        </TransitionEngine>
      </UpdateGate>
    </BrowserRouter>
  );
}
