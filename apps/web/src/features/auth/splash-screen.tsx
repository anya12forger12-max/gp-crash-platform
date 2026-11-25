import { useContext, useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card, ProgressBar } from "@gp/ui";
import { Plane, ShieldCheck, Zap, RotateCcw } from "lucide-react";
import type { AppDispatch, RootState } from "../../app/store.js";
import { sessionCleared, sessionRestored, errorRaised, hydrateStoredTokens, tokensHydrated } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { UpdateBlocked, useVersionCheck, VersionGateContext } from "./update-gate.js";

/**
 * Splash — 06_FRONTEND.md: logo + progress, native OTA check, mandatory update
 * progress, then stored token decides Home vs Login. Runs while the session
 * status is "idle" so the router never bounces a first-load visitor straight to
 * /login before the version check has happened.
 *
 * The version decision itself lives in `useVersionCheck` so the router can
 * apply the same gate to public routes. This component owns the progress bar
 * and token hydration only.
 */
export function SplashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const accessToken = useSelector((s: RootState) => s.session.accessToken);
  // One OTA check per load: when the router already owns the gate, reuse its
  // answer instead of calling /v1/app/version a second time. Standalone use
  // (tests, embedded splash) still performs its own check.
  const sharedGate = useContext(VersionGateContext);
  const ownGate = useVersionCheck(sharedGate === null);
  const gate = sharedGate ?? ownGate;
  const [progress, setProgress] = useState(0.12);
  const [startupError, setStartupError] = useState<string | null>(null);

  // Report an unreachable OTA endpoint without treating it as a block.
  useEffect(() => {
    if (gate.error && !gate.blocked) dispatch(errorRaised(gate.error));
  }, [dispatch, gate.error, gate.blocked]);

  useEffect(() => {
    // Do not hydrate a session until the update decision is in: a blocked
    // build must never establish a session, even behind a splash screen.
    if (gate.checking || gate.blocked) return;
    let cancelled = false;
    const ticker = setInterval(() => setProgress((p) => Math.min(0.9, p + 0.06)), 120);

    const run = async () => {
      setStartupError(null);
      setProgress(0.12);
      try {
        // Native Preferences reads are async; hydrate before asking `/me` so a
        // signed-in APK user is not bounced to login on every cold start.
        const stored = await hydrateStoredTokens();
        if (stored) dispatch(tokensHydrated(stored));
        if (stored?.accessToken ?? accessToken) {
          const me = await endpoints.me();
          if (cancelled) return;
          // `/v1/auth/me` answers `{ user }`; passing the envelope itself as
          // the user would store `{ user: {...} }` and render an empty name.
          // `sessionRestored` only fills in the user: if `me()` hit an expired
          // access token, the api client has already refreshed and rotated the
          // pair in the store, and re-dispatching the token from this closure
          // would put the expired one back.
          dispatch(sessionRestored({ user: { ...me.user, email: me.user.email ?? undefined } }));
        } else {
          dispatch(sessionCleared());
        }
      } catch (e) {
        if (cancelled) return;
        // never trap the user on the splash: fall through to anonymous
        const message = e instanceof Error ? e.message : "startup check failed";
        setStartupError(message);
        dispatch(errorRaised(message));
        dispatch(sessionCleared());
      } finally {
        if (!cancelled) {
          setProgress(1);
          clearInterval(ticker);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      clearInterval(ticker);
    };
  }, [dispatch, accessToken, gate.checking, gate.blocked]);

  if (gate.blocked) {
    return (
      <UpdateBlocked
        blocked={gate.blocked}
        error={gate.error}
        onRetry={() => {
          setStartupError(null);
          gate.retry();
        }}
      />
    );
  }

  return (
    <div className="app-atmosphere relative min-h-full">
      <span className="aurora-orb left-[-8%] top-[6%] h-64 w-64 bg-[var(--primary)]" />
      <span className="aurora-orb bottom-[4%] right-[-10%] h-72 w-72 bg-[var(--accent-2)]" />
      <div className="relative z-10 flex min-h-full flex-col items-center justify-center gap-7 p-6">
        <div className="relative">
          <div aria-hidden className="orbit-ring absolute -inset-5 animate-spin-slow" />
          <div
            aria-hidden
            className="grid h-24 w-24 animate-float place-items-center rounded-[var(--radius-xl)] text-white shadow-glow"
            style={{ background: "var(--grad-brand)" }}
          >
            <Plane size={44} strokeWidth={1.8} />
          </div>
        </div>
        <div className="text-center">
          <h1 className="text-[var(--text-3xl)] font-extrabold tracking-tight">
            Aviator<span className="text-[var(--accent)]">.</span>
          </h1>
          <p className="mt-1 text-[var(--text-sm)]" aria-live="polite">
            {startupError ??
              (gate.error && !gate.blocked
                ? gate.error
                : gate.checking
                  ? "Checking for updates…"
                  : "Ready")}
          </p>
        </div>

        <Card className="w-full max-w-xs p-4 shadow-lg">
          <ProgressBar percent={progress * 100} label="Loading" />
          <div className="mt-3 flex items-center justify-center gap-3">
            <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              <ShieldCheck size={12} className="text-[var(--success)]" /> Provably fair
            </span>
            <span aria-hidden className="h-3 w-px bg-[var(--hairline)]" />
            <span aria-hidden className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              <Zap size={12} className="text-[var(--warning)]" /> instant payouts
            </span>
          </div>
        </Card>

        {startupError ? (
          <Button
            variant="ghost"
            onClick={() => {
              setStartupError(null);
              window.location.reload();
            }}
            data-testid="retry-startup-check"
          >
            <RotateCcw size={17} /> Retry check
          </Button>
        ) : null}
      </div>
    </div>
  );
}
