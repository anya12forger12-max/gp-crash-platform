import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { BrandLogo, Button, Card } from "@gp/ui";
import { NeoLoader } from "../../components/loading/loader.js";
import { ShieldCheck, Zap, RefreshCw, Download, RotateCcw, Smartphone } from "lucide-react";
import type { AppDispatch, RootState } from "../../app/store.js";
import { sessionCleared, sessionRestored, errorRaised, hydrateStoredTokens, tokensHydrated } from "../../app/store.js";
import { endpoints, isApkDownloadUrl, isVerifiableUpdate, type AppVersionAnswer } from "../../api/client.js";
import { getAppInfo } from "../../lib/native-bridge.js";

/**
 * Splash — 06_FRONTEND.md: logo + indeterminate loader, native OTA check,
 * mandatory update gate, then stored token decides Home vs Login. Runs while
 * the session status is "idle" so the router never bounces a first-load visitor
 * straight to /login before the version check has happened.
 */
export function SplashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const accessToken = useSelector((s: RootState) => s.session.accessToken);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // A mandatory update means this client must not be allowed to continue: it is the
  // control that keeps a known-vulnerable build out of a real-money app.
  const [blocked, setBlocked] = useState<AppVersionAnswer | null>(null);
  // Re-checking after an APK install is the only way out of the native gate. A
  // reload would repeat the same answer until the OS actually swaps the APK.
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setBlocked(null);
    setError(null);
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      setError(null);
      setBlocked(null);
      setChecking(true);
      try {
        // The real build version, injected from package.json. It used to be the
        // literal "1.0.0" while package.json said 0.1.0, so every OTA comparison ran
        // against a fiction.
        //
        // Checked in its own try/catch: an unreachable OTA endpoint is not an
        // update decision. Falling through to the outer catch used to clear the
        // session, so a transient `/v1/app/version` failure logged every signed-in
        // player out -- while an anonymous visitor hitting the exact same failure
        // walked straight past the gate. Failing closed on the *session* and open
        // on the *gate* protected nothing. Now the version failure is reported,
        // and the stored-token check below still runs.
        let version: AppVersionAnswer | null = null;
        try {
          // `current` is the web bundle built into this APK; `native` is the
          // APK shell version from Capacitor. Passing the bundle version for
          // both made the service compare min_native_version against the wrong
          // number, so compatible shells were told to upgrade their APK.
          const nativeVersion = (await getAppInfo()).version || import.meta.env.VITE_APP_VERSION;
          version = await endpoints.appVersion(import.meta.env.VITE_APP_VERSION, nativeVersion);
        } catch (e) {
          if (!cancelled) dispatch(errorRaised(e instanceof Error ? e.message : "version check failed"));
        }
        if (cancelled) return;
        // The native gate is checked BEFORE the OTA notice. A bundle that needs a
        // newer APK arrives as `updateAvailable: false, nativeUpdateRequired: true`;
        // the old client discarded those fields and showed a "Ready" splash with
        // no way to discover the upgrade.
        if (version?.nativeUpdateRequired) {
          setBlocked(version);
          return;
        }
        if (version && version.updateAvailable && version.mandatory) {
          /**
           * Previously this set a message -- "A mandatory update is downloading" --
           * and then fell straight through to `endpoints.me()` and logged the user
           * in. Nothing was ever downloaded, and the gate that exists to keep a
           * vulnerable client out was a string. Now it stops here.
           */
          if (!isVerifiableUpdate(version)) {
            // an update we cannot integrity-check is not an update we can honour;
            // refusing is the only safe reading, and saying so beats proceeding
            setError(
              `Update ${version.version} cannot be verified (missing a valid SHA-256 checksum). ` +
                `Refusing to continue.`,
            );
            setBlocked(version);
            return;
          }
          setBlocked(version);
          return;
        }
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
        dispatch(errorRaised(e instanceof Error ? e.message : "startup check failed"));
        dispatch(sessionCleared());
      } finally {
        if (!cancelled) {
          setChecking(false);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [dispatch, accessToken, attempt]);

  // A blocked client is rendered as blocked and nothing else: no session is
  // established, so the router cannot move it past this point. The two gates have
  // different remedies -- an OTA bundle arrives on reload, an APK must be
  // installed first and then re-checked.
  if (blocked) {
    const native = blocked.nativeUpdateRequired;
    const canDownload = native && isApkDownloadUrl(blocked.apkUrl);
    return (
      <div className="app-atmosphere relative min-h-full">
        <div
          className="pointer-events-auto relative z-10 flex min-h-full flex-col items-center justify-center gap-5 p-6"
          role="alertdialog"
          aria-labelledby="update-required"
          aria-describedby="update-required-detail"
        >
          <span aria-hidden className="grid h-20 w-20 place-items-center rounded-[var(--radius-xl)] bg-[var(--grad-brand)] text-[var(--brand-text)] shadow-glow">
            {native ? <Smartphone size={34} strokeWidth={1.8} /> : <RefreshCw size={32} strokeWidth={1.8} />}
          </span>
          <div className="text-center">
            <span className="eyebrow">Platform update</span>
            <h1 id="update-required" className="mt-2 font-display text-[var(--text-2xl)] font-extrabold">
              {native ? "Android update required" : "Update required"}
            </h1>
          </div>
          <Card className="max-w-sm p-5 text-center">
            <p id="update-required-detail" className="text-[var(--text-sm)] leading-relaxed text-[var(--text-muted)]">
              {error ??
                (native
                  ? `This bundle needs Android ${blocked.minNativeVersion || "a newer version"} or newer. ` +
                    (canDownload
                      ? "Install the latest APK, then check again."
                      : "Get the latest APK from the official download page, then check again.")
                  : `Version ${blocked.version} must be installed before you can continue. ` +
                    `This build is no longer accepted.`)}
            </p>
          </Card>
          <div className="flex flex-wrap items-center justify-center gap-3">
            {canDownload ? (
              <a
                className="inline-flex h-14 items-center justify-center gap-2 rounded-[var(--radius-lg)] bg-brand px-6 font-display text-[var(--text-lg)] font-bold text-[var(--brand-text)] shadow-glow transition hover:-translate-y-0.5 hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--info)]"
                href={blocked.apkUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="download-apk"
              >
                <Download size={17} /> Download Android update
              </a>
            ) : null}
            {native ? (
              <Button size="lg" variant="ghost" onClick={retry} data-testid="recheck-update">
                <RotateCcw size={17} /> Check again
              </Button>
            ) : (
              <Button size="lg" onClick={() => globalThis.location.reload()} data-testid="reload-for-update">
                <RefreshCw size={17} /> Reload
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-atmosphere relative min-h-full">
      <span className="aurora-orb left-[-8%] top-[6%] h-64 w-64 bg-[var(--primary)]" />
      <span className="aurora-orb bottom-[4%] right-[-10%] h-72 w-72 bg-[var(--accent-2)]" />
      <div className="pointer-events-auto relative z-10 flex min-h-full flex-col items-center justify-center gap-7 p-6">
        <div className="relative">
          <div aria-hidden className="orbit-ring absolute -inset-5 animate-spin-slow" />
          <BrandLogo variant="loading" tone="auto" height={96} />
        </div>
        <div className="text-center">
          <h1 className="font-display text-[var(--text-3xl)] font-extrabold tracking-[var(--tracking-display)]">
            Aviator<span className="text-[var(--brand-gold)]">.</span>
          </h1>
          <p className="mt-1 text-[10px] font-bold uppercase tracking-[var(--tracking-label)] text-[var(--brand-cyan)]">
            NEON EMPIRE
          </p>
          <p className="mt-2 text-[var(--text-sm)] text-[var(--text-muted)]" aria-live="polite">
            {error ?? (checking ? "Checking for updates…" : "Ready")}
          </p>
        </div>

        <Card className="w-full max-w-xs p-4 shadow-lg">
          {checking ? <NeoLoader variant="app" compact /> : null}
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

        {error ? (
          <Button variant="ghost" onClick={retry} data-testid="retry-startup-check">
            <RotateCcw size={17} /> Retry check
          </Button>
        ) : null}
      </div>
    </div>
  );
}
