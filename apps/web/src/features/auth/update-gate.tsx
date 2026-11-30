import { createContext, useEffect, useState, type ReactNode } from "react";
import { Button, Card } from "@gp/ui";
import { RefreshCw, Download, RotateCcw, Smartphone } from "lucide-react";
import {
  endpoints,
  isApkDownloadUrl,
  isVerifiableUpdate,
  type AppVersionAnswer,
} from "../../api/client.js";
import { getAppInfo } from "../../lib/native-bridge.js";

/**
 * The mandatory-update decision, shared by the splash and the router.
 *
 * Keeping it in the splash alone meant /login, /register, /support and every
 * /legal/* route rendered (and let a client establish a session) without ever
 * asking the OTA service whether the build was still accepted. The hook is the
 * single implementation; the router wraps every route with it.
 */
export interface VersionGateState {
  checking: boolean;
  blocked: AppVersionAnswer | null;
  error: string | null;
  retry: () => void;
}

/** The router's decision, shared with the splash so startup makes one check. */
export const VersionGateContext = createContext<VersionGateState | null>(null);

/**
 * @param enabled false when an ancestor `UpdateGate` already owns the check.
 * The splash still calls the hook (React hook order is fixed) but only renders
 * the shared answer instead of issuing a second OTA request.
 */
export function useVersionCheck(enabled = true): VersionGateState {
  const [checking, setChecking] = useState(enabled);
  const [blocked, setBlocked] = useState<AppVersionAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const run = async () => {
      setChecking(true);
      setBlocked(null);
      setError(null);
      let version: AppVersionAnswer | null = null;
      try {
        // `current` is the web bundle; `native` is the APK shell version from
        // Capacitor. Passing the bundle version twice compared min_native_version
        // against the wrong number and forced needless APK upgrades.
        const nativeVersion = (await getAppInfo()).version || import.meta.env.VITE_APP_VERSION;
        version = await endpoints.appVersion(import.meta.env.VITE_APP_VERSION, nativeVersion);
      } catch (e) {
        // An unreachable OTA endpoint is not an update decision. Report it,
        // but let the session bootstrap continue: a transient outage must not
        // log every player out or trap a new visitor.
        if (!cancelled) setError(e instanceof Error ? e.message : "version check failed");
      }
      if (cancelled) return;
      // Native gate first: a bundle needing a newer APK is answered with
      // `updateAvailable: false, nativeUpdateRequired: true`.
      if (version?.nativeUpdateRequired) {
        setBlocked(version);
      } else if (version?.updateAvailable && version.mandatory) {
        if (!isVerifiableUpdate(version)) {
          setError(
            `Update ${version.version} cannot be verified (missing a valid SHA-256 checksum). ` +
              `Refusing to continue.`,
          );
          setBlocked(version);
        } else {
          setBlocked(version);
        }
      }
      setChecking(false);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [attempt, enabled]);

  return {
    checking,
    blocked,
    error,
    retry: () => setAttempt((n) => n + 1),
  };
}

/** The blocked build is rendered instead of every route; no session is made. */
export function UpdateBlocked({
  blocked,
  error,
  onRetry,
}: {
  blocked: AppVersionAnswer;
  error: string | null;
  onRetry: () => void;
}) {
  const native = blocked.nativeUpdateRequired;
  const canDownload = native && isApkDownloadUrl(blocked.apkUrl);
  return (
    <div className="app-atmosphere relative min-h-full" data-testid="update-gate">
      <div
        className="relative z-10 flex min-h-full flex-col items-center justify-center gap-5 p-6"
        role="alertdialog"
        aria-labelledby="update-required"
        aria-describedby="update-required-detail"
      >
        <span aria-hidden className="grid h-20 w-20 place-items-center rounded-[var(--radius-xl)] bg-[var(--grad-brand)] text-white shadow-glow">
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
              className="inline-flex h-14 items-center justify-center gap-2 rounded-[var(--radius-lg)] bg-brand px-6 font-display text-[var(--text-lg)] font-bold text-white shadow-glow transition hover:-translate-y-0.5 hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--info)]"
              href={blocked.apkUrl}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="download-apk"
            >
              <Download size={17} /> Download Android update
            </a>
          ) : null}
          {native ? (
            <Button size="lg" variant="ghost" onClick={onRetry} data-testid="recheck-update">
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

/** Wraps the whole router so no entry point can skip the version decision. */
export function UpdateGate({ children }: { children: ReactNode }) {
  const gate = useVersionCheck();
  if (gate.blocked) {
    return <UpdateBlocked blocked={gate.blocked} error={gate.error} onRetry={gate.retry} />;
  }
  if (gate.checking) {
    // No route may render -- and no login may be submitted -- until the OTA
    // decision is in. A short branded placeholder is enough here; the full
    // splash takes over once the shared gate reports ready.
    return (
      <div className="app-atmosphere relative min-h-full" role="status" aria-live="polite">
        <div className="relative z-10 flex min-h-full flex-col items-center justify-center gap-3 p-6">
          <RefreshCw size={28} className="animate-spin text-[var(--accent)]" aria-hidden />
          <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Checking for updates…</p>
        </div>
      </div>
    );
  }
  return <VersionGateContext.Provider value={gate}>{children}</VersionGateContext.Provider>;
}
