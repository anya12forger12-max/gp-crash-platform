import { useContext, useEffect } from "react";
import { useDispatch, useSelector } from "react-redux";
import { BrandLogo, Button, Card } from "@gp/ui";
import { NeoLoader } from "../../components/loading/loader.js";
import { ShieldCheck, Zap, RotateCcw } from "lucide-react";
import type { AppDispatch, RootState } from "../../app/store.js";
import { sessionCleared, sessionRestored, errorRaised, hydrateStoredTokens, tokensHydrated, consentRequiredChanged } from "../../app/store.js";
import { endpoints } from "../../api/client.js";
import { UpdateBlocked, useVersionCheck, VersionGateContext } from "./update-gate.js";

/**
 * Splash — 06_FRONTEND.md: logo + loader, native OTA check, mandatory update
 * gate, then stored token decides Home vs Login. Runs while the session status
 * is "idle" so the router never bounces a first-load visitor straight to
 * /login before the version check has happened.
 *
 * The version decision itself lives in `useVersionCheck` so the router can
 * apply the same gate to public routes. This component owns the session
 * bootstrap and the branded progress UI only.
 */
export function SplashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const accessToken = useSelector((s: RootState) => s.session.accessToken);
  const sharedGate = useContext(VersionGateContext);
  const ownGate = useVersionCheck(sharedGate === null);
  const gate = sharedGate ?? ownGate;

  // Report an unreachable OTA endpoint without treating it as a block.
  useEffect(() => {
    if (gate.error && !gate.blocked) dispatch(errorRaised(gate.error));
  }, [dispatch, gate.error, gate.blocked]);

  useEffect(() => {
    // Do not hydrate a session until the update decision is in: a blocked
    // build must never establish a session, even behind a splash screen.
    if (gate.checking || gate.blocked) return;
    let cancelled = false;
    const run = async () => {
      try {
        // Native Preferences reads are async; hydrate before asking `/me` so a
        // signed-in APK user is not bounced to login on every cold start.
        const stored = await hydrateStoredTokens();
        if (cancelled) return;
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
          // A document version change since the stored acceptance blocks the
          // app on the consent screen until the player accepts again.
          dispatch(consentRequiredChanged(me.consent?.required ?? false));
          dispatch(sessionRestored({ user: { ...me.user, email: me.user.email ?? undefined } }));
        } else {
          dispatch(sessionCleared());
        }
      } catch (e) {
        if (cancelled) return;
        // never trap the user on the splash: fall through to anonymous
        const message = e instanceof Error ? e.message : "startup check failed";
        dispatch(errorRaised(message));
        dispatch(sessionCleared());
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [dispatch, accessToken, gate.checking, gate.blocked]);

  if (gate.blocked) {
    return <UpdateBlocked blocked={gate.blocked} error={gate.error} onRetry={gate.retry} />;
  }

  return (
    <div className="app-atmosphere relative min-h-full" data-testid="splash-screen">
      <span className="aurora-orb left-[-8%] top-[6%] h-64 w-64 bg-[var(--primary)]" />
      <span className="aurora-orb bottom-[4%] right-[-10%] h-72 w-72 bg-[var(--accent-2)]" />
      <div className="pointer-events-auto relative z-10 flex min-h-full flex-col items-center justify-center gap-7 p-6">
        <div className="relative">
          <div aria-hidden className="orbit-ring absolute -inset-5 animate-spin-slow" />
          <BrandLogo variant="loading" tone="auto" height={96} />
        </div>
        <div className="text-center">
          <h1 className="font-display text-[var(--text-3xl)] font-extrabold tracking-[var(--tracking-display)]">
            NeonVegas<span className="text-[var(--brand-gold)]">.</span>
          </h1>
          <p className="mt-1 text-[10px] font-bold uppercase tracking-[var(--tracking-label)] text-[var(--brand-cyan)]">
            PLAYER PLATFORM
          </p>
          <p className="mt-2 text-[var(--text-sm)] text-[var(--text-muted)]" aria-live="polite">
            {gate.error ?? (gate.checking ? "Checking for updates…" : "Ready")}
          </p>
        </div>

        <Card className="w-full max-w-xs p-4 shadow-lg">
          {gate.checking ? <NeoLoader variant="app" compact /> : null}
          <div className="mt-3 flex items-center justify-center gap-3">
            <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              <ShieldCheck size={12} className="text-[var(--success)]" /> Provably fair
            </span>
            <span aria-hidden className="h-3 w-px bg-[var(--hairline)]" />
            <span className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
              <Zap size={12} className="text-[var(--warning)]" /> instant payouts
            </span>
          </div>
        </Card>

        {gate.error ? (
          <Button variant="ghost" onClick={gate.retry} data-testid="retry-startup-check">
            <RotateCcw size={17} /> Retry check
          </Button>
        ) : null}
      </div>
    </div>
  );
}
