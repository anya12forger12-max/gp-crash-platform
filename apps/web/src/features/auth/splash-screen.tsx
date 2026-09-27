import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card } from "@gp/ui";
import type { AppDispatch, RootState } from "../../app/store.js";
import { sessionCleared, sessionEstablished, errorRaised } from "../../app/store.js";
import { endpoints } from "../../api/client.js";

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

  useEffect(() => {
    let cancelled = false;
    // creep the bar so a slow network doesn't look like a hang
    const ticker = setInterval(() => setProgress((p) => Math.min(0.9, p + 0.06)), 120);

    const run = async () => {
      try {
        const version = await endpoints.appVersion("1.0.0", "1.0.0");
        if (cancelled) return;
        if (version.updateAvailable && version.mandatory) {
          setError("A mandatory update is downloading. This may take a moment…");
        }
        if (accessToken) {
          const me = await endpoints.me();
          if (cancelled) return;
          dispatch(sessionEstablished({ user: me, accessToken }));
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
  }, [dispatch, accessToken]);

  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-6 p-6">
      <div
        aria-hidden
        className="grid h-20 w-20 place-items-center rounded-3xl text-4xl"
        style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
      >
        ✈️
      </div>
      <div className="text-center">
        <h1 className="text-[var(--text-2xl)] font-extrabold">
          GP<span style={{ color: "var(--primary)" }}>CRASH</span>
        </h1>
        <p className="mt-1 text-[var(--text-sm)] text-[var(--text-muted)]">
          {error ?? (checking ? "Checking for updates…" : "Ready")}
        </p>
      </div>

      <Card className="w-full max-w-xs p-3">
        <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-2)]">
          <div
            className="h-full transition-[width] duration-200"
            style={{ width: `${Math.round(progress * 100)}%`, background: "linear-gradient(90deg, var(--primary), var(--mult-high))" }}
          />
        </div>
        <p className="mt-2 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
          Provably fair · instant payouts
        </p>
      </Card>

      {error ? (
        <Button variant="ghost" onClick={() => window.location.assign("/login")}>
          Continue anyway
        </Button>
      ) : null}
    </div>
  );
}
