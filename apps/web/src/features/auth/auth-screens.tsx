import { useEffect, useState } from "react";
import { useLocation, useNavigate, Link } from "react-router-dom";
import { useDispatch } from "react-redux";
import { Button, Card, InlineMessage, Input } from "@gp/ui";
import type { AppDispatch } from "../../app/store.js";
import { sessionEstablished, errorRaised } from "../../app/store.js";
import { consumeReferral, pendingReferral } from "../referral/referral-capture.js";
import { endpoints } from "../../api/client.js";

/** Stable per-install device id; the gateway forwards it as X-Device-Id. */
function deviceId(): string {
  const key = "gp.deviceId";
  let id = localStorage.getItem(key);
  if (!id) {
    // Math.random is not cryptographically strong, so build the id from the
    // browser's crypto API when available and fall back deterministically.
    const randomPart =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
        : Math.random().toString(36).slice(2, 18);
    id = `web-${randomPart}-${Date.now().toString(36)}`;
    localStorage.setItem(key, id);
  }
  return id;
}

function safeReturnTo(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === "string" && from.startsWith("/") && !from.startsWith("//") ? from : "/";
}

export function LoginScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!login || !password || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await endpoints.login({
        login,
        password,
        deviceId: deviceId(),
        appVersion: import.meta.env.VITE_APP_VERSION,
      });
      dispatch(
        sessionEstablished({
          // auth answers `email: string | null`; the store's User models it as
          // optional, so normalise here rather than widening User for one field
          user: { ...res.user, email: res.user.email ?? undefined, role: res.user.role },
          accessToken: res.tokens.accessToken,
          refreshToken: res.tokens.refreshToken,
        }),
      );
      navigate(safeReturnTo(location.state), { replace: true });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not sign in";
      setError(message);
      dispatch(errorRaised(message));
    } finally {
      // never leave the button stuck loading
      setBusy(false);
    }
  };

  return (
    <div className="gp-enter flex min-h-full flex-col justify-center gap-4 p-5">
      <div className="flex flex-col items-center gap-2 py-6">
        <div
          aria-hidden
          className="gp-logo gp-logo-halo grid h-16 w-16 place-items-center rounded-2xl text-3xl"
          style={{ background: "linear-gradient(135deg, var(--primary), var(--mult-high))" }}
        >
          ✈️
        </div>
        <h1 className="text-[var(--text-2xl)] font-extrabold">
          Avi<span style={{ color: "var(--primary)" }}>ator</span>
        </h1>
        <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Play smart. Cash out before it flies.</p>
      </div>

      <Card className="gp-panel flex flex-col gap-3 p-4">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Input
            label="Email, phone or username"
            value={login}
            autoComplete="username"
            onChange={(e) => setLogin(e.target.value)}
            placeholder="you@example.com"
          />
          <div className="relative">
            <Input
              label="Password"
              type={show ? "text" : "password"}
              value={password}
              autoComplete="current-password"
              onChange={(e) => setPassword(e.target.value)}
              suffix={
                <button
                  type="button"
                  aria-label={show ? "Hide password" : "Show password"}
                  onClick={() => setShow((v) => !v)}
                  className="gp-pressable gp-focus-ring inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--radius-input)]"
                >
                  {show ? "🙈" : "👁️"}
                </button>
              }
            />
          </div>

          {error ? (
            <InlineMessage tone="error" className="rounded-[var(--radius-input)] bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] px-3 py-2">
              {error}
            </InlineMessage>
          ) : null}

          <Button type="submit" size="lg" fullWidth loading={busy} disabled={!login || !password} className="gp-glow-primary">
            Sign in
          </Button>

          <div className="flex items-center justify-between text-[var(--text-sm)]">
            <Link to="/register" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center font-semibold text-[var(--info)]">
              Create account
            </Link>
            {/* No /support route exists; keep the row from navigating to the
                catch-all redirect that silently drops users on the home page. */}
            <span className="text-[var(--text-muted)]">18+ only</span>
          </div>
        </form>
      </Card>

      <p className="px-2 text-center text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">
        18+ only. Every round is provably fair — verify any outcome before you play.
      </p>
    </div>
  );
}

export function RegisterScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const notice = (() => {
    const value = (location.state as { notice?: unknown } | null)?.notice;
    return typeof value === "string" ? value : null;
  })();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // a code captured from the landing deep link prefills the field, and a code
  // arriving while the form is open updates it live
  const [referral, setReferral] = useState(() => pendingReferral() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // live password strength, 0..4
  const strength = (() => {
    let s = 0;
    if (password.length >= 8) s++;
    if (password.length >= 12) s++;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) s++;
    if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) s++;
    return s;
  })();
  const strengthLabel = ["Too weak", "Weak", "Fair", "Good", "Strong"][strength]!;
  const strengthColor = ["var(--danger)", "var(--danger)", "var(--warning)", "var(--info)", "var(--success)"][strength]!;

  useEffect(() => {
    const onRef = (e: Event) => {
      const code = (e as CustomEvent<{ code: string }>).detail?.code;
      if (code) setReferral(code);
    };
    window.addEventListener("gp:referral", onRef);
    return () => window.removeEventListener("gp:referral", onRef);
  }, []);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await endpoints.register({
        username,
        email: email || undefined,
        password,
        deviceId: deviceId(),
        appVersion: import.meta.env.VITE_APP_VERSION,
        // prefer whatever was captured natively over the typed field
        referralCode: pendingReferral() ?? (referral || undefined),
      });
      // the code is spent once the account exists; the mapping is permanent
      consumeReferral();
      dispatch(
        sessionEstablished({
          user: { ...res.user, email: res.user.email ?? undefined },
          accessToken: res.tokens.accessToken,
          refreshToken: res.tokens.refreshToken,
        }),
      );
      navigate(safeReturnTo(location.state), { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the account");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="gp-enter flex min-h-full flex-col justify-center gap-4 p-5">
      <h1 className="py-4 text-center text-[var(--text-2xl)] font-extrabold">Create your account</h1>
      <Card className="gp-panel flex flex-col gap-3 p-4">
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {notice ? (
            <InlineMessage tone="info" className="rounded-[var(--radius-input)] bg-[color-mix(in_srgb,var(--info)_12%,transparent)] px-3 py-2">
              {notice}
            </InlineMessage>
          ) : null}
          <Input label="Username" value={username} onChange={(e) => setUsername(e.target.value.replace(/\s/g, ""))} hint="3–20 characters" />
          <Input label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Input label="Password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          {password ? (
            <div className="flex items-center gap-2">
              <div className="flex flex-1 gap-1">
                {[0, 1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-1.5 flex-1 rounded-full transition-[background-color] duration-[var(--dur-press)] ease-[var(--ease)]"
                    style={{ background: i < strength ? strengthColor : "var(--surface-2)" }}
                  />
                ))}
              </div>
              <span className="text-[var(--text-xs)] font-semibold" style={{ color: strengthColor }}>
                {strengthLabel}
              </span>
            </div>
          ) : null}
          <Input label="Referral code (optional)" value={referral} onChange={(e) => setReferral(e.target.value.toUpperCase())} />

          {error ? (
            <InlineMessage tone="error" className="rounded-[var(--radius-input)] bg-[color-mix(in_srgb,var(--danger)_15%,transparent)] px-3 py-2">
              {error}
            </InlineMessage>
          ) : null}

          <Button type="submit" size="lg" fullWidth loading={busy} disabled={!username || !password} className="gp-glow-primary">
            Sign up
          </Button>
          <p className="text-center text-[var(--text-sm)] text-[var(--text-muted)]">
            Already have an account?{" "}
            <Link to="/login" className="gp-focus-ring gp-pressable inline-flex min-h-11 items-center font-semibold text-[var(--info)]">
              Sign in
            </Link>
          </p>
        </form>
      </Card>
    </div>
  );
}
