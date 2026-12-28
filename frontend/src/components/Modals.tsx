import { useEffect, useState } from "react";
import { useGameStore } from "../lib/store";
import { computeCrashPointBrowser } from "../lib/verify";
import type { VerifyResult } from "../lib/verify";
import { useDialog } from "../lib/use-dialog";

/* FairnessModal + RulesModal (Frontend Design Specification §11).
   Focus-trapped dialogs that close on Escape and restore focus to the trigger. */

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

export function RulesModal({ onClose }: { onClose: () => void }) {
  const ref = useDialog(onClose);
  const houseEdge = useGameStore((s) => s.limits.houseEdge);
  const crashMax = useGameStore((s) => s.limits.crashMax);
  const minBet = useGameStore((s) => s.limits.minBet);
  const maxBet = useGameStore((s) => s.limits.maxBet);
  const maxWin = useGameStore((s) => s.limits.maxWin);
  const bettingWindowMs = useGameStore((s) => s.limits.bettingWindowMs);

  const edge = Number(houseEdge);
  const edgePct = formatPercent(edge * 100);
  const rtpPct = formatPercent((1 - edge) * 100);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" tabIndex={-1} ref={ref} role="dialog" aria-modal="true" aria-label="Rules">
        <div className="close-row">
          <h2>How to play</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--text-muted)" }}>
          Place a bet before the round starts. The plane takes off and the multiplier rises.
          Cash out before the plane flies away and you win <b>stake × multiplier</b>.
          If you wait too long, you lose your stake.
        </p>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--text-muted)" }}>
          Each panel also has an <b>Auto</b> tab: set an auto cash-out target, or start an auto-bet
          session with a rounds count and optional stop rules (balance below, single win above,
          total loss limit). Stop an active auto-bet at any time.
        </p>
        <h3>House edge & RTP</h3>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--text-muted)" }}>
          The house edge is {edgePct}%, so the published RTP is {rtpPct}%. Over millions of rounds
          the long-run return to players converges to this value. Crash multipliers are capped at{" "}
          {crashMax}x and each betting window lasts {formatPercent(bettingWindowMs / 1000)}s.
        </p>
        <h3>Limits</h3>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--text-muted)" }}>
          Stake limits are {minBet}–{maxBet}, and the maximum win per bet is {maxWin}.
        </p>
        <h3>Fairness</h3>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--text-muted)" }}>
          Every round's crash point is committed to with a SHA-256 hash{" "}
          <i>before</i> betting opens, then the server seed is revealed after the crash.
          Use the Fairness dialog to verify any round yourself.
        </p>
        <h3>Responsible gaming</h3>
        <p style={{ fontSize: 14, lineHeight: 1.6, color: "var(--text-muted)" }}>
          Set limits, take breaks, and never play with money you can't afford to lose.
          Crash games have a built-in house edge.
        </p>
      </div>
    </div>
  );
}

export function TermsModal({ onClose }: { onClose: () => void }) {
  const ref = useDialog(onClose);
  const {
    acceptTerms,
    acceptPrivacy,
    acceptAge,
    hasAcceptedTerms,
    hasAcceptedPrivacy,
    hasAcceptedAge,
    setAcceptTerms,
    setAcceptPrivacy,
    setAcceptAge,
  } = useGameStore();

  const [version, setVersion] = useState("v1.0");

  const handleAcceptTerms = () => {
    setAcceptTerms(true);
    localStorage.setItem("aviator_terms", version);
  };
  const handleAcceptPrivacy = () => {
    setAcceptPrivacy(true);
    localStorage.setItem("aviator_privacy", version);
  };
  const handleAcceptAge = () => {
    setAcceptAge(true);
    localStorage.setItem("aviator_age", version);
  };

  // Restore from localStorage on mount so the modal doesn't re-appear
  // after a page reload if already accepted.
  useEffect(() => {
    const storedTerms = localStorage.getItem("aviator_terms");
    const storedPrivacy = localStorage.getItem("aviator_privacy");
    const storedAge = localStorage.getItem("aviator_age");
    if (storedTerms && storedPrivacy && storedAge) {
      setAcceptTerms(!!storedTerms);
      setAcceptPrivacy(!!storedPrivacy);
      setAcceptAge(!!storedAge);
    }
  }, []);

  // Persist to localStorage whenever any flag changes
  useEffect(() => {
    if (hasAcceptedTerms) localStorage.setItem("aviator_terms", version);
    if (hasAcceptedPrivacy) localStorage.setItem("aviator_privacy", version);
    if (hasAcceptedAge) localStorage.setItem("aviator_age", version);
  }, [hasAcceptedTerms, hasAcceptedPrivacy, hasAcceptedAge, version]);

  const allAccepted = hasAcceptedTerms && hasAcceptedPrivacy && hasAcceptedAge;

  // Close automatically once all three are accepted.
  useEffect(() => {
    if (allAccepted) {
      const timer = setTimeout(onClose, 300);
      return () => clearTimeout(timer);
    }
  }, [allAccepted, onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (allAccepted && e.target === e.currentTarget) onClose(); }}>
      <div className="modal" tabIndex={-1} ref={ref} role="dialog" aria-modal="true" aria-label="Terms & conditions">
        <div className="close-row">
          <h2>Terms & Conditions</h2>
          {allAccepted && <button className="modal-close" onClick={onClose} aria-label="Close">×</button>}
        </div>

        <p style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-muted)", marginBottom: 12 }}>
          By continuing, you confirm that:
        </p>

        <ul style={{ fontSize: 13, lineHeight: 1.5, color: "var(--text-muted)", marginBottom: 16, marginTop: 4, paddingLeft: 18 }}>
          <li style={{ marginBottom: 8 }}>
            <strong>You are at least 18 years old.</strong>
          </li>
          <li style={{ marginBottom: 8 }}>
            <strong>You accept the Terms of Service.</strong>
          </li>
          <li style={{ marginBottom: 8 }}>
            <strong>You accept the Privacy Policy.</strong>
          </li>
        </ul>

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <button
            className="action-btn"
            onClick={handleAcceptAge}
            aria-pressed={hasAcceptedAge}
          >
            {hasAcceptedAge ? "Age confirmed" : "I am 18+"}
          </button>
          <button
            className="action-btn"
            onClick={handleAcceptTerms}
            aria-pressed={hasAcceptedTerms}
          >
            {hasAcceptedTerms ? "Terms accepted" : "Accept Terms"}
          </button>
          <button
            className="action-btn"
            onClick={handleAcceptPrivacy}
            aria-pressed={hasAcceptedPrivacy}
          >
            {hasAcceptedPrivacy ? "Privacy accepted" : "Accept Privacy"}
          </button>
        </div>
        <p style={{ fontSize: 12, color: "var(--text-muted)", marginTop: 12 }}>
          All three confirmations are required before using the app.
        </p>
      </div>
    </div>
  );
}

export function FairnessModal({ onClose }: { onClose: () => void }) {
  const ref = useDialog(onClose);
  const seedHash = useGameStore((s) => s.seedHash);
  const nextSeedHash = useGameStore((s) => s.nextSeedHash);
  const revealedSeed = useGameStore((s) => s.revealedSeed);
  const storedClientSeed = useGameStore((s) => s.clientSeed);
  const storedNonce = useGameStore((s) => s.nonce);
  const houseEdge = useGameStore((s) => s.limits.houseEdge);
  const crashMax = useGameStore((s) => s.limits.crashMax);

  const [serverSeed, setServerSeed] = useState(revealedSeed ?? "");
  const [clientSeed, setClientSeed] = useState(storedClientSeed);
  const [nonce, setNonce] = useState(storedNonce ? String(storedNonce) : "0");
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (revealedSeed) setServerSeed(revealedSeed);
  }, [revealedSeed]);

  useEffect(() => {
    if (storedClientSeed) setClientSeed(storedClientSeed);
    if (storedNonce) setNonce(String(storedNonce));
  }, [storedClientSeed, storedNonce]);

  const verify = async () => {
    setError("");
    setResult(null);
    try {
      const server = serverSeed.trim();
      const client = clientSeed.trim() || "x";
      const nonceNum = Number(nonce);
      if (!server) throw new Error("Server seed required");
      if (!Number.isInteger(nonceNum) || nonceNum < 0) {
        throw new Error("Nonce must be a non-negative integer");
      }
      const r = await computeCrashPointBrowser(
        server,
        client,
        nonceNum,
        houseEdge,
        seedHash || undefined,
        crashMax,
      );
      setResult(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" tabIndex={-1} ref={ref} role="dialog" aria-modal="true" aria-label="Provably fair">
        <div className="close-row">
          <h2>Provably fair</h2>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <h3>Current round commitment</h3>
        <div style={{ fontFamily: "var(--font-num)", fontSize: 12, wordBreak: "break-all", color: "var(--text-muted)" }}>
          {seedHash || "No active round"}
        </div>

        <h3>Next round commitment</h3>
        <div style={{ fontFamily: "var(--font-num)", fontSize: 12, wordBreak: "break-all", color: "var(--text-muted)" }}>
          {nextSeedHash || "No active round"}
        </div>
        <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "8px 0 0" }}>
          The next round's server seed is already committed here, and its client seed will be
          derived from this round's revealed seed - so the operator cannot choose a seed after
          seeing it.
        </p>

        <h3>Last revealed seed</h3>
        <div style={{ fontFamily: "var(--font-num)", fontSize: 12, wordBreak: "break-all", color: revealedSeed ? "var(--win)" : "var(--text-muted)" }}>
          {revealedSeed || "The seed is revealed after the round crashes"}
        </div>

        <h3>Verify a round</h3>
        <p style={{ fontSize: 12, color: "var(--text-muted)", margin: "0 0 8px" }}>
          Uses this deployment's house edge ({houseEdge}) and crash cap ({crashMax}x).
        </p>
        <label htmlFor="v-server">Server seed</label>
        <input id="v-server" value={serverSeed} onChange={(e) => setServerSeed(e.target.value)} placeholder="revealed server seed" />
        <label htmlFor="v-client">Client seed</label>
        <input id="v-client" value={clientSeed} onChange={(e) => setClientSeed(e.target.value)} placeholder="client seed (or x)" />
        <label htmlFor="v-nonce">Nonce</label>
        <input id="v-nonce" value={nonce} onChange={(e) => setNonce(e.target.value.replace(/\D/g, ""))} placeholder="0" />

        <button
          className="action-btn bet"
          style={{ marginTop: 14, width: "100%" }}
          onClick={verify}
        >
          VERIFY
        </button>

        {error && <div style={{ color: "var(--crash)", marginTop: 10, fontSize: 13 }}>{error}</div>}

        {result && (
          <div className="verify-result">
            <div>Seed hash: <span style={{ fontFamily: "var(--font-num)" }}>{result.seedHash}</span></div>
            {result.commitmentMatches !== null && (
              <div>
                Commitment:{" "}
                {result.commitmentMatches ? (
                  <span className="ok">MATCHES the published hash ✓</span>
                ) : (
                  <span className="bad">does NOT match the published hash ✗</span>
                )}
              </div>
            )}
            <div>Recomputed crash point: <b className="ok">{result.crashPoint}x</b></div>
          </div>
        )}
      </div>
    </div>
  );
}