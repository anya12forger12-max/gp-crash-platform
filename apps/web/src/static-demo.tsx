import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Navigate, Route, Routes, useNavigate } from "react-router-dom";
import { Button, Card, CustomCursor, Input } from "@gp/ui";
import { LandingScreen } from "./features/landing/landing-screen.js";
import { TermsOfServiceScreen } from "./features/legal/terms-of-service-screen.js";
import { PrivacyPolicyScreen } from "./features/legal/privacy-policy-screen.js";
import { LegalDisclaimerScreen } from "./features/legal/legal-disclaimer-screen.js";
import { IntellectualPropertyPolicyScreen } from "./features/legal/intellectual-property-screen.js";
import { AgeVerificationPolicyScreen } from "./features/legal/age-verification-policy-screen.js";
import { RefundCancellationPolicyScreen } from "./features/legal/refund-cancellation-screen.js";
import "@gp/ui/tokens.css";
import "./styles.css";

/**
 * Static, backend-free build of the public demo.
 *
 * This entry exists so the demo can be hosted on GitHub Pages with a stable
 * HTTPS URL. It renders the same landing page and legal surfaces as the app,
 * but sign-in/sign-up are deliberately simulated: no gateway, account, wallet
 * or payment endpoint is called. HashRouter keeps deep links working on a
 * static host that has no rewrite rules.
 */

function AmbientLayer() {
  return (
    <div className="cp-ambient-layer" aria-hidden="true">
      <div className="cp-grid" />
      <div className="cp-scanlines" />
      <div className="cp-noise" />
      <div
        className="cp-streak"
        style={{ top: -20, left: 0, width: "45%", height: "30vh", backgroundSize: "45vw 1px", animation: "cp-streak-scroll 32s linear infinite" }}
      />
      <div
        className="cp-streak"
        style={{ top: 40, right: 0, width: "45%", height: "28vh", animation: "cp-streak-scroll 38s linear infinite 2s" }}
      />
      <div className="cp-orb cp-orb-1" />
      <div className="cp-orb cp-orb-2" />
      <div className="cp-orb cp-orb-3" />
    </div>
  );
}

function SimulatedAuth({ mode }: { mode: "login" | "register" }) {
  const navigate = useNavigate();
  const [identity, setIdentity] = useState("");
  const [password, setPassword] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const register = mode === "register";
  return (
    <div className="gp-enter flex min-h-full flex-col justify-center gap-4 p-5">
      <div className="flex flex-col items-center gap-2 py-6">
        <div
          aria-hidden
          className="gp-logo gp-logo-halo grid h-16 w-16 place-items-center rounded-2xl text-3xl"
          style={{ background: "linear-gradient(135deg, var(--casino-gold-bright), var(--primary))" }}
        >
          ✈️
        </div>
        <h1 className="text-[var(--text-2xl)] font-extrabold">AVIATOR</h1>
        <p className="text-[var(--text-sm)] text-[var(--text-muted)]">The City of Lights — {register ? "join the club" : "welcome back"}.</p>
      </div>

      <Card className="gp-panel flex flex-col gap-3 p-4">
        <p className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--casino-gold)_35%,transparent)] bg-[rgba(255,215,120,0.08)] px-3 py-2 text-[var(--text-xs)] text-[var(--casino-ink)]">
          Static demo: no account is created and no money moves. Enter any details to preview the flow.
        </p>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (identity.trim() && password) setSubmitted(true);
          }}
        >
          <Input
            label={register ? "Email or username" : "Email, phone or username"}
            value={identity}
            onChange={(event) => setIdentity(event.target.value)}
            autoComplete="username"
            placeholder="you@example.com"
          />
          <Input
            label="Password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={register ? "new-password" : "current-password"}
            placeholder="••••••••"
          />
          {submitted ? (
            <p role="status" className="text-[var(--text-sm)] text-[var(--success)]">
              Demo only — you are signed in with simulated credit.
            </p>
          ) : null}
          <Button type="submit" magnetic className="min-h-12" style={{ background: "linear-gradient(135deg, var(--casino-gold-bright), var(--casino-gold-deep))", color: "var(--casino-velvet)" }}>
            {register ? "Create account" : "Sign in"}
          </Button>
        </form>
        <Button variant="ghost" onClick={() => navigate("/")}>
          Back to the floor
        </Button>
      </Card>
      <p className="text-center text-[var(--text-xs)] text-[var(--text-muted)]">18+ only · Demo play · No real-money gambling</p>
    </div>
  );
}

function StaticApp() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<LandingScreen />} />
        <Route path="/login" element={<SimulatedAuth mode="login" />} />
        <Route path="/register" element={<SimulatedAuth mode="register" />} />
        <Route path="/legal/terms" element={<TermsOfServiceScreen />} />
        <Route path="/legal/privacy" element={<PrivacyPolicyScreen />} />
        <Route path="/legal/disclaimer" element={<LegalDisclaimerScreen />} />
        <Route path="/legal/intellectual-property" element={<IntellectualPropertyPolicyScreen />} />
        <Route path="/legal/age-verification" element={<AgeVerificationPolicyScreen />} />
        <Route path="/legal/refund-cancellation" element={<RefundCancellationPolicyScreen />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("#root missing from static-demo.html");

createRoot(root).render(
  <StrictMode>
    <AmbientLayer />
    <CustomCursor />
    <StaticApp />
  </StrictMode>,
);
