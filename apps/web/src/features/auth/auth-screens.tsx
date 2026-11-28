import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Navigate, useNavigate, useLocation, Link } from "react-router-dom";
import { useDispatch, useSelector } from "react-redux";
import { Button, Card, Input, BrandBadge, BrandFrame, BrandLogo } from "@gp/ui";
import {
  ShieldCheck,
  Zap,
  Eye,
  EyeOff,
  ArrowRight,
  Sparkles,
  LockKeyhole,
  User as UserIcon,
  Gift,
  KeyRound,
  MailCheck,
  ArrowLeft,
} from "lucide-react";
import type { AppDispatch, RootState } from "../../app/store.js";
import { sessionEstablished, errorRaised } from "../../app/store.js";
import { SplashScreen } from "./splash-screen.js";
import { consumeReferral, pendingReferral } from "../referral/referral-capture.js";
import { ApiError, endpoints, secureRandomId } from "../../api/client.js";

/** Stable per-install device id; the gateway forwards it as X-Device-Id. */
function deviceId(): string {
  const key = "gp.deviceId";
  let id = localStorage.getItem(key);
  if (!id) {
    id = `web-${secureRandomId(16)}-${Date.now().toString(36)}`;
    localStorage.setItem(key, id);
  }
  return id;
}

/** The destination RequireAuth stashed before bouncing an anonymous visitor. */
export function authReturnPath(state: unknown): string | null {
  const from = (state as { from?: unknown } | null)?.from;
  if (typeof from !== "string" || !from.startsWith("/")) return null;
  // `//host` is a network-path reference: React Router hands it to the History
  // API and the browser leaves the app's origin after login. Backslashes and
  // control characters are normalized the same way by browsers.
  const hasUnsafeChar = Array.from(from).some((char) => {
    const code = char.codePointAt(0) ?? 0;
    return char === "\\" || code <= 0x1f || code === 0x7f;
  });
  if (from.startsWith("//") || hasUnsafeChar) return null;
  // A stale state pointing at an auth screen would only create a redirect loop.
  if (from === "/login" || from === "/register" || from === "/forgot") return null;
  try {
    const base = typeof window === "undefined" ? "http://localhost" : window.location.origin;
    const url = new URL(from, base);
    if (url.origin !== base) return null;
    // Return a normalized same-origin path, preserving query and hash.
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const status = useSelector((s: RootState) => s.session.status);
  const location = useLocation();
  if (status === "idle") return <SplashScreen />;
  if (status === "anonymous") {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }
  return <>{children}</>;
}

/** Keep signed-in players out of the auth screens without stranding them there. */
export function GuestOnly({ children }: { children: ReactNode }) {
  const status = useSelector((s: RootState) => s.session.status);
  const location = useLocation();
  if (status === "idle") return <SplashScreen />;
  if (status === "authenticated") {
    return <Navigate to={authReturnPath(location.state) ?? "/"} replace />;
  }
  return <>{children}</>;
}

/** Shared cinematic frame: brand story on the left, form on the right. */
function AuthFrame({
  title,
  subtitle,
  children,
  footer,
  onSubmit,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  return (
    <div className="app-atmosphere relative min-h-full">
      <div className="pointer-events-auto relative z-10 mx-auto flex min-h-full w-full max-w-5xl flex-col items-center justify-center gap-8 px-4 py-8 lg:grid lg:grid-cols-[1fr_1fr] lg:gap-14 lg:px-6">
        {/* brand panel */}
        <div className="motion-enter hidden lg:block">
          <div className="mb-7 flex items-center gap-3">
            <BrandLogo variant="icon" height={48} tone="auto" decorative />
            <BrandLogo variant="horizontal" height={40} tone="auto" />
          </div>
          <h2 className="font-display text-[clamp(2.4rem,4vw,3.4rem)] font-extrabold leading-[1.02] tracking-tight">
            Play smart.<br />
            <span className="gradient-text">Cash out first.</span>
          </h2>
          <p className="mt-5 max-w-md text-[var(--text-lg)] leading-relaxed text-[var(--text-muted)]">
            The crash game where every round is provably fair, every payout is server-authoritative,
            and the multiplier is yours to ride.
          </p>
          <div className="mt-8 flex flex-wrap gap-2">
            <BrandBadge accent="cyan"><ShieldCheck size={13} /> Provably fair</BrandBadge>
            <BrandBadge accent="blue"><Zap size={13} /> Instant payouts</BrandBadge>
            <BrandBadge accent="gold"><Sparkles size={13} /> 18+ only</BrandBadge>
          </div>
          <BrandFrame aria-hidden accent="purple" className="relative mt-10 h-40 max-w-md overflow-hidden p-5 shadow-lg">
            <div className="orbit-ring absolute -right-10 -top-10 h-48 w-48" />
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-[var(--text-muted)]">Illustrative round</p>
            <p className="mt-1 font-display text-[var(--text-3xl)] font-extrabold text-[var(--mult-high)] tabular-nums">12.84×</p>
            <p className="mt-2 text-[var(--text-xs)] text-[var(--text-muted)]">Cashed out at 12.84× · paid instantly</p>
          </BrandFrame>
        </div>

        {/* form */}
        <div className="motion-enter w-full max-w-md" style={{ animationDelay: "100ms" }}>
          <div className="mx-auto mb-6 flex w-fit flex-col items-center gap-2 lg:hidden">
            <BrandLogo variant="icon" height={44} tone="auto" decorative />
            <BrandLogo variant="horizontal" height={30} tone="auto" />
          </div>
          <h1 className="mb-1 text-center font-display text-[var(--text-2xl)] font-extrabold tracking-tight lg:text-left">
            {title}
          </h1>
          <p className="mb-5 text-center text-[var(--text-sm)] text-[var(--text-muted)] lg:text-left">
            {subtitle}
          </p>
          <Card className="p-5 shadow-lg sm:p-6">
            {onSubmit ? (
              <form onSubmit={onSubmit} className="flex flex-col gap-4">
                {children}
              </form>
            ) : (
              <div className="flex flex-col gap-4">{children}</div>
            )}
          </Card>
          <div className="mt-5 text-center text-[var(--text-sm)] text-[var(--text-muted)]">{footer}</div>
          <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
            <LockKeyhole size={12} className="text-[var(--success)]" />
            18+ only. Every round is provably fair — verify any outcome before you play.
          </p>
        </div>
      </div>
    </div>
  );
}

function ErrorNotice({ message }: { message: string }) {
  return (
    <p role="alert" className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] px-3 py-2 text-[var(--text-sm)] font-semibold text-[var(--danger)]">
      {message}
    </p>
  );
}

export function LoginScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const passwordReset = (location.state as { passwordReset?: boolean } | null)?.passwordReset === true;
  const from = authReturnPath(location.state);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [code, setCode] = useState("");
  const [needsCode, setNeedsCode] = useState(false);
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
        ...(needsCode ? { code } : {}),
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
      // replace keeps the auth screen out of the back/forward history
      navigate(from ?? "/", { replace: true });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not sign in";
      if (e instanceof ApiError && e.code === "MFA_REQUIRED") setNeedsCode(true);
      setError(message);
      dispatch(errorRaised(message));
    } finally {
      // never leave the button stuck loading
      setBusy(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  return (
    <AuthFrame
      title="Welcome back"
      subtitle="Sign in to pick up where you left off."
      onSubmit={onSubmit}
      footer={
        <>
          New here?{" "}
          <Link
            to="/register"
            state={from ? { from } : undefined}
            className="inline-flex min-h-[var(--tap-min)] items-center px-1 font-bold text-[var(--primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
          >
            Create an account <ArrowRight size={13} className="inline" />
          </Link>
        </>
      }
    >
      {passwordReset ? (
        <p role="status" className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--success)_30%,transparent)] bg-[color-mix(in_srgb,var(--success)_10%,transparent)] p-3 text-[var(--text-sm)] text-[var(--success)]">
          Password updated. Sign in with your new password.
        </p>
      ) : null}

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
              className="grid h-11 w-11 place-items-center rounded-lg text-[var(--text-muted)] transition-colors hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
            >
              {show ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          }
        />
      </div>

      {needsCode ? (
        <Input
          label="Authenticator code"
          value={code}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="6-digit code"
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
      ) : null}

      {error ? <ErrorNotice message={error} /> : null}

      <Button
        type="submit"
        size="lg"
        fullWidth
        loading={busy}
        disabled={!login || !password || (needsCode && !/^\d{6}$/.test(code))}
      >
        Sign in <ArrowRight size={17} />
      </Button>

      <div className="flex items-center justify-between border-t border-[var(--hairline)] pt-4 text-[var(--text-sm)]">
        <Link
          to="/forgot"
          state={from ? { from } : undefined}
          className="inline-flex min-h-[var(--tap-min)] items-center px-1 font-semibold text-[var(--info)] transition-colors hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        >
          Forgot password?
        </Link>
        <Link to="/support" className="inline-flex min-h-[var(--tap-min)] items-center px-1 font-semibold text-[var(--text-muted)] transition-colors hover:text-[var(--primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
          Need help?
        </Link>
        <Link to="/legal/terms" className="inline-flex min-h-[var(--tap-min)] items-center px-1 text-[var(--text-muted)] transition-colors hover:text-[var(--primary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
          Terms
        </Link>
      </div>
    </AuthFrame>
  );
}

export function RegisterScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const from = authReturnPath(location.state);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // A declaration is not KYC: the service records it as `pending` and never as
  // a verified adult. It is still a deliberate act by the player, rather than
  // the static "18+ only" badge that could be ignored.
  const [ageConfirmed, setAgeConfirmed] = useState(false);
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
    if (busy || !ageConfirmed) return;
    setBusy(true);
    setError(null);
    try {
      const res = await endpoints.register({
        username,
        email: email || undefined,
        password,
        deviceId: deviceId(),
        appVersion: import.meta.env.VITE_APP_VERSION,
        ageConfirmed: true,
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
      // replace keeps the auth screen out of the back/forward history
      navigate(from ?? "/", { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the account");
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  return (
    <AuthFrame
      title="Create your account"
      subtitle="A few details and you're in the game."
      onSubmit={onSubmit}
      footer={
        <>
          Already have an account?{" "}
          <Link
            to="/login"
            state={from ? { from } : undefined}
            className="inline-flex min-h-[var(--tap-min)] items-center px-1 font-bold text-[var(--primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
          >
            Sign in
          </Link>
        </>
      }
    >
      <Input
        label="Username"
        value={username}
        onChange={(e) => setUsername(e.target.value.replace(/\s/g, ""))}
        hint="3–20 characters"
      />
      <Input label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <Input
        label="Password"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {password ? (
        <div className="flex items-center gap-2">
          <div className="flex flex-1 gap-1">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-1.5 flex-1 rounded-full transition-colors"
                style={{ background: i < strength ? strengthColor : "var(--surface-2)" }}
              />
            ))}
          </div>
          <span className="text-[var(--text-xs)] font-bold" style={{ color: strengthColor }}>
            {strengthLabel}
          </span>
        </div>
      ) : null}
      <Input
        label="Referral code (optional)"
        value={referral}
        onChange={(e) => setReferral(e.target.value.toUpperCase())}
      />

      <label className="flex cursor-pointer items-start gap-2 text-xs text-[var(--text-muted)]">
        <input
          type="checkbox"
          data-testid="age-confirm"
          className="h-11 w-11 shrink-0 accent-[var(--primary)]"
          checked={ageConfirmed}
          onChange={(e) => setAgeConfirmed(e.target.checked)}
        />
        <span>
          I confirm I am at least 18 years old and agree to the{" "}
          <Link to="/legal/age-verification" className="inline-flex min-h-[var(--tap-min)] items-center px-1 font-bold text-[var(--primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
            age verification policy
          </Link>
          . A declaration is not proof of age; verification may be required before money actions.
        </span>
      </label>

      {error ? <ErrorNotice message={error} /> : null}

      <Button type="submit" size="lg" fullWidth loading={busy} disabled={!username || !password || !ageConfirmed}>
        <Gift size={17} /> Sign up <ArrowRight size={17} />
      </Button>
      <p className="flex items-center justify-center gap-1.5 text-[var(--text-xs)] text-[var(--text-muted)]">
        <UserIcon size={12} /> Your username is public. Play responsibly.
      </p>
    </AuthFrame>
  );
}

/** Public OTP reset flow required by 06_FRONTEND.md and 02_API.md. */
export function ForgotPasswordScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const from = authReturnPath(location.state);
  const [step, setStep] = useState<"request" | "reset">("request");
  const [login, setLogin] = useState("");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requestCode = async () => {
    if (!login.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.forgotPassword(login.trim());
      setStep("reset");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send a reset code");
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!/^\d{6}$/.test(otp) || password.length < 8 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.resetPassword({ login: login.trim(), otp, newPassword: password });
      // carry the original destination through the mandatory sign-in step
      navigate("/login", {
        replace: true,
        state: { passwordReset: true, ...(from ? { from } : {}) },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reset your password");
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (step === "request") void requestCode();
    else void reset();
  };

  return (
    <AuthFrame
      title={step === "request" ? "Reset your password" : "Enter your code"}
      subtitle={
        step === "request"
          ? "We will send a one-time code to the email or phone on your account."
          : "A six-digit code was sent. It expires shortly."
      }
      onSubmit={onSubmit}
      footer={
        <Link
          to="/login"
          state={from ? { from } : undefined}
          className="inline-flex min-h-[var(--tap-min)] items-center gap-1 px-1 font-bold text-[var(--primary)] hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]"
        >
          <ArrowLeft size={13} /> Back to sign in
        </Link>
      }
    >
      <div aria-hidden className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-brand text-white shadow-glow">
        {step === "request" ? <MailCheck size={26} /> : <KeyRound size={26} />}
      </div>
      <Input
        label="Email, phone or username"
        value={login}
        autoComplete="username"
        disabled={step === "reset"}
        onChange={(e) => setLogin(e.target.value)}
      />
      {step === "reset" ? (
        <>
          <Input
            label="6-digit code"
            value={otp}
            inputMode="numeric"
            maxLength={6}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
            hint="Check your email or messages"
          />
          <Input
            label="New password"
            type="password"
            value={password}
            autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)}
            hint="At least 8 characters"
          />
        </>
      ) : null}

      {error ? <ErrorNotice message={error} /> : null}

      {step === "request" ? (
        <Button type="submit" size="lg" fullWidth loading={busy} disabled={!login.trim()}>
          <MailCheck size={17} /> Send reset code
        </Button>
      ) : (
        <Button
          type="submit"
          size="lg"
          fullWidth
          loading={busy}
          disabled={!/^\d{6}$/.test(otp) || password.length < 8}
        >
          <KeyRound size={17} /> Reset password
        </Button>
      )}
      {step === "reset" ? (
        <button
          type="button"
          className="text-center text-[var(--text-xs)] font-semibold text-[var(--text-muted)] hover:text-[var(--primary)]"
          onClick={() => {
            setStep("request");
            setOtp("");
            setPassword("");
            setError(null);
          }}
        >
          Use a different account
        </button>
      ) : null}
    </AuthFrame>
  );
}
