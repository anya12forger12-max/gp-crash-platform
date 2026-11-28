import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card } from "@gp/ui";
import type { AppDispatch, RootState } from "../../app/store.js";
import { sessionCleared, sessionRestored, errorRaised } from "../../app/store.js";
import { endpoints, isApkDownloadUrl, isVerifiableUpdate, type AppVersionAnswer } from "../../api/client.js";
import { getAppInfo, isNative } from "../../lib/native-bridge.js";
import { checkOtaUpdate, getInstalledBundleVersion, rollbackOta } from "../../native/ota.js";

/**
 * Splash — 06_FRONTEND.md: logo + progress, native OTA check, mandatory update
 * progress, then stored token decides Home vs Login. Runs while the session
 * status is "idle" so the router never bounces a first-load visitor straight to
 * /login before the version check has happened.
 */
export function SplashScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const accessToken = useSelector((s: RootState) => s.session.accessToken);
  const [progress, setProgress] = useState(0.12);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  // A mandatory update means this client must not be allowed to continue: it is the
  // control that keeps a known-vulnerable build out of a real-money app.
  const [blocked, setBlocked] = useState<AppVersionAnswer | null>(null);
  // Re-checking after an APK install is the only way out of the native gate. A
  // page reload would repeat the same answer until the OS actually swaps the APK.
  const [attempt, setAttempt] = useState(0);
  const retry = () => {
    setBlocked(null);
    setError(null);
    setInstalling(false);
    setAttempt((n) => n + 1);
  };

  useEffect(() => {
    let cancelled = false;
    // creep the bar so a slow network doesn't look like a hang
    const ticker = setInterval(() => setProgress((p) => Math.min(0.9, p + 0.06)), 120);

    const run = async () => {
      setError(null);
      setBlocked(null);
      setInstalling(false);
      setChecking(true);
      setProgress(0.12);
      try {
        // `current` is the installed SPA bundle version; `native` is the APK
        // shell version from Capacitor App.getInfo(). Using the SPA version for
        // both made the OTA service offer bundles whose min_native_version the
        // installed APK could not satisfy (and hid real native gates).
        const current = await getInstalledBundleVersion();
        const native = (await getAppInfo()).version;

        // Checked in its own try/catch: an unreachable OTA endpoint is not an
        // update decision. Falling through to the outer catch used to clear the
        // session, so a transient `/v1/app/version` failure logged every signed-in
        // player out -- while an anonymous visitor hitting the exact same failure
        // walked straight past the gate. Failing closed on the *session* and open
        // on the *gate* protected nothing. Now the version failure is reported,
        // and the stored-token check below still runs.
        let version: AppVersionAnswer | null = null;
        try {
          version = await endpoints.appVersion(current, native);
        } catch (e) {
          if (!cancelled) dispatch(errorRaised(e instanceof Error ? e.message : "version check failed"));
        }
        if (cancelled) return;
        // The native gate is checked BEFORE the OTA notice. A bundle that needs a
        // newer APK arrives as `updateAvailable: false, nativeUpdateRequired: true`;
        // the old client discarded both fields on the type boundary and showed a
        // "Ready" splash with no way to discover the upgrade.
        if (version?.nativeUpdateRequired) {
          setBlocked(version);
          return;
        }
        if (version?.updateAvailable && version.mandatory) {
          /**
           * A mandatory notice used to be a string and a Reload button: nothing
           * downloaded, hashed or installed. A well-formed checksum is only a
           * precondition -- `checkOtaUpdate` fetches the ZIP, hashes the bytes
           * with Web Crypto and compares that digest before any installer runs.
           * While it runs the splash stays blocked so a known-vulnerable bundle
           * cannot sign the player in.
           */
          if (!isVerifiableUpdate(version)) {
            setError(
              `Update ${version.version} cannot be verified (missing a valid SHA-256 checksum). ` +
                `Refusing to continue.`,
            );
            setBlocked(version);
            return;
          }
          setBlocked(version);
          setInstalling(true);
          const result = await checkOtaUpdate({ answer: version });
          if (cancelled) return;
          setInstalling(false);
          if (result.status === "installed" || result.status === "scheduled") {
            // `set()` reloads the WebView itself; stay blocked until it does.
            setError(`${result.message} Restarting…`);
            return;
          }
          // Verification failure or a missing native installer: say which, and
          // never reload into the old vulnerable bundle pretending it succeeded.
          setError(`Update ${version.version} could not be installed. ${result.message}`);
          return;
        }
        if (version?.updateAvailable && isNative()) {
          // Optional updates apply on next launch. Try `next()` in the
          // background; a failure must not block the player or clear the
          // session. A browser has no installer, so do not spam an error on
          // every reload for a bundle that can never be applied there.
          void checkOtaUpdate({ answer: version }).then((result) => {
            if (!cancelled && result.status !== "installed" && result.status !== "scheduled") {
              dispatch(errorRaised(result.message));
            }
          });
        }
        if (accessToken) {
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
          setProgress(1);
          setChecking(false);
          clearInterval(ticker);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      clearInterval(ticker);
    };
  }, [dispatch, accessToken, attempt]);

  // A blocked client is rendered as blocked and nothing else: no session is
  // established, so the router cannot move it past this point. The two gates have
  // different remedies: an OTA bundle is installed above, an APK must be installed
  // first and then re-checked.
  if (blocked) {
    const native = blocked.nativeUpdateRequired;
    const canDownload = native && isApkDownloadUrl(blocked.apkUrl);
    return (
      <div className="flex min-h-full flex-col items-center justify-center gap-4 p-6" role="alertdialog"
           aria-labelledby="update-required" aria-describedby="update-required-detail">
        <h1 id="update-required" className="text-lg font-bold text-[var(--text-2xl)]">
          {native ? "Android update required" : installing ? "Installing update…" : "Update required"}
        </h1>
        <p id="update-required-detail" className="max-w-xs text-center text-[var(--text-sm)] text-[var(--text-muted)]">
          {error ??
            (native
              ? `This bundle needs Android ${blocked.minNativeVersion} or newer. ` +
                (canDownload
                  ? "Install the latest APK, then check again."
                  : "Get the latest APK from the official download page, then check again.")
              : `Version ${blocked.version} is required before you can continue.`)}
        </p>
        {canDownload ? (
          <a
            className="gp-pressable gp-focus-ring inline-flex min-h-11 items-center justify-center rounded-lg px-5 text-sm font-semibold text-white"
            style={{ background: "var(--primary)" }}
            href={blocked.apkUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="download-apk"
          >
            Download Android update
          </a>
        ) : null}
        {native ? (
          <Button variant="ghost" onClick={retry} data-testid="recheck-update">
            Check again
          </Button>
        ) : (
          <>
            <Button onClick={retry} loading={installing} disabled={installing} data-testid="retry-update">
              {installing ? "Installing…" : "Retry update"}
            </Button>
            <Button
              variant="ghost"
              data-testid="rollback-update"
              onClick={() => {
                void (async () => {
                  const ok = await rollbackOta();
                  if (ok) {
                    retry();
                  } else {
                    setError("Automatic rollback is unavailable in this APK. Install the previous signed APK instead.");
                  }
                })();
              }}
            >
              Use previous version
            </Button>
            <Button variant="ghost" onClick={() => globalThis.location.reload()} data-testid="reload-for-update">
              Reload
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="gp-enter flex min-h-full flex-col items-center justify-center gap-6 p-6">
      <div
        aria-hidden
        className="gp-logo gp-logo-halo grid h-20 w-20 place-items-center rounded-3xl text-4xl"
        style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
      >
        ✈️
      </div>
      <div className="text-center">
        <h1 className="text-[var(--text-2xl)] font-extrabold">
          Avi<span style={{ color: "var(--primary)" }}>ator</span>
        </h1>
        <p className="mt-1 text-[var(--text-sm)] text-[var(--text-muted)]">
          {error ?? (checking ? "Checking for updates…" : "Ready")}
        </p>
      </div>

      <Card className="gp-panel w-full max-w-xs p-3">
        <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
          <div
            className="gp-bar-shimmer h-full transition-[width] duration-200"
            style={{ width: `${Math.round(progress * 100)}%`, background: "linear-gradient(90deg, var(--primary), var(--mult-high))" }}
          />
        </div>
        <p className="mt-2 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
          Provably fair · instant payouts
        </p>
      </Card>

      {error ? (
        <Button variant="ghost" onClick={retry} data-testid="retry-startup-check">
          Retry check
        </Button>
      ) : null}
    </div>
  );
}
