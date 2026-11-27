import { useEffect, useState, type ReactNode } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { useDispatch } from "react-redux";
import { Button, Input, Badge } from "@gp/ui";
import {
  Plane,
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
import type { AppDispatch } from "../../app/store.js";
import { sessionEstablished, errorRaised } from "../../app/store.js";
import { consumeReferral, pendingReferral } from "../referral/referral-capture.js";
import { endpoints } from "../../api/client.js";
import { ART, SceneBackdrop } from "../../components/visual-system.js";

/**
 * Auth-gated landing CTAs and the route guard both hand the auth screens a
 * `from` destination. Only known internal application routes are accepted: an
 * arbitrary location state must never become a redirect target.
 */
const RETURN_PREFIXES = [
  "/crash", "/roulette", "/blackjack", "/poker", "/slot", "/games",
  "/command", "/discover", "/favorites", "/history", "/profile", "/settings",
  "/fairness", "/responsible-gaming", "/vip", "/referral", "/leaderboard",
  "/rewards", "/promotions", "/wallet", "/notifications", "/support",
  "/personalization",
] as const;

function returnPath(state: unknown): string | null {
  if (!state || typeof state !== "object") return null;
  const from = (state as { from?: unknown }).from;
  if (typeof from !== "string" || !from.startsWith("/")) return null;
  return RETURN_PREFIXES.some((prefix) => from === prefix || from.startsWith(`${prefix}/`))
    ? from
    : null;
}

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

/** Shared cinematic frame: brand story on the left, form on the right. */
function AuthFrame({
  title,
  subtitle,
  children,
  footer,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <div className="relative min-h-full overflow-hidden bg-[var(--bg)]">
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <SceneBackdrop artwork={ART.hero} scrim="strong" opacity={0.38} />
      </div>
      <div className="relative z-10 mx-auto flex min-h-full w-full max-w-6xl flex-col items-center justify-center gap-10 px-4 py-10 lg:grid lg:grid-cols-[1fr_minmax(360px,440px)] lg:gap-16 lg:px-8">
        {/* brand panel */}
        <div className="animate-fade-up hidden lg:block">
          <div className="mb-8 flex items-center gap-3">
            <span aria-hidden className="grid h-12 w-12 place-items-center rounded-2xl bg-[var(--grad-brand)] text-white shadow-glow">
              <Plane size={24} strokeWidth={2.2} />
            </span>
            <span className="font-display text-[var(--text-2xl)] font-bold tracking-tight text-[var(--text)]">
              Neon<span className="text-[var(--gold)]">Vegas</span>
            </span>
          </div>
          <p className="eyebrow">Futuristic Las Vegas · 2077</p>
          <h2 className="display-title mt-4 text-[clamp(2.8rem,5vw,4.4rem)] text-[var(--text)]">
            Enter the <span className="gradient-text">city.</span>
          </h2>
          <p className="mt-6 max-w-lg text-[var(--text-base)] leading-relaxed text-[var(--text-muted)]">
            A cinematic demo casino with its own game rooms, a command center, and progress drawn from your actual play. Simulated credits only.
          </p>
          <div className="mt-8 flex flex-wrap gap-2">
            <Badge tone="success"><ShieldCheck size={13} /> Provably fair</Badge>
            <Badge tone="info"><Sparkles size={13} /> Demo credits only</Badge>
            <Badge tone="warning"><Zap size={13} /> 18+ only</Badge>
          </div>
        </div>

        {/* form */}
        <div className="w-full max-w-md animate-fade-up" style={{ animationDelay: "100ms" }}>
          <div className="mb-6 text-center lg:hidden">
            <span aria-hidden className="mx-auto mb-3 grid h-14 w-14 place-items-center rounded-2xl bg-[var(--grad-brand)] text-white shadow-glow">
              <Plane size={26} strokeWidth={2.2} />
            </span>
            <p className="font-display text-[var(--text-xl)] font-bold text-[var(--text)]">
              Neon<span className="text-[var(--gold)]">Vegas</span>
            </p>
          </div>
          <h1 className="mb-1 text-center font-display text-[var(--text-3xl)] font-bold tracking-tight text-[var(--text)] lg:text-left">
            {title}
          </h1>
          <p className="mb-5 text-center text-[var(--text-sm)] text-[var(--text-muted)] lg:text-left">
            {subtitle}
          </p>
          <div className="glass-float rounded-[var(--radius-xl)] p-5 shadow-lg sm:p-7">
            <div className="flex flex-col gap-4">{children}</div>
          </div>
          <div className="mt-5 text-center text-[var(--text-sm)] text-[var(--text-muted)]">{footer}</div>
          <p className="mt-6 flex items-center justify-center gap-1.5 text-center text-[var(--text-xs)] text-[var(--text-muted)]">
            <LockKeyhole size={12} className="text-[var(--success)]" />
            18+ only. Outcomes are server-authoritative and verifiable.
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
  const locationState = location.state as { passwordReset?: boolean } | null;
  const passwordReset = locationState?.passwordReset === true;
  const destination = returnPath(location.state);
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
      navigate(destination ?? "/");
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
    <AuthFrame
      title="Welcome back"
      subtitle="Sign in to pick up where you left off."
      footer={
        <>
          New here?{" "}
          <Link
            to="/register"
            state={destination ? { from: destination } : undefined}
            className="inline-flex min-h-11 items-center font-bold text-[var(--primary)] hover:underline"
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
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
        placeholder="you@example.com"
      />
      <div className="relative">
        <Input
          label="Password"
          type={show ? "text" : "password"}
          value={password}
          autoComplete="current-password"
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
          suffix={
            <button
              type="button"
              aria-label={show ? "Hide password" : "Show password"}
              onClick={() => setShow((v) => !v)}
              className="grid h-9 w-9 place-items-center rounded-lg text-[var(--text-muted)] transition-colors hover:text-[var(--text)]"
            >
              {show ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          }
        />
      </div>

      {error ? <ErrorNotice message={error} /> : null}

      <Button size="lg" fullWidth loading={busy} disabled={!login || !password} onClick={() => void submit()}>
        Sign in <ArrowRight size={17} />
      </Button>

      <div className="flex items-center justify-between border-t border-[var(--hairline)] pt-4 text-[var(--text-sm)]">
        <Link to="/forgot" className="inline-flex min-h-11 items-center font-semibold text-[var(--info)] transition-colors hover:underline">
          Forgot password?
        </Link>
        <Link to="/support" className="inline-flex min-h-11 items-center font-semibold text-[var(--text-muted)] transition-colors hover:text-[var(--primary)]">
          Need help?
        </Link>
        <Link to="/legal/terms" className="inline-flex min-h-11 items-center text-[var(--text-muted)] transition-colors hover:text-[var(--primary)]">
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
  const destination = returnPath(location.state);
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
      navigate(destination ?? "/");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the account");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame
      title="Create your account"
      subtitle="A few details and you're in the game."
      footer={
        <>
          Already have an account?{" "}
          <Link
            to="/login"
            state={destination ? { from: destination } : undefined}
            className="font-bold text-[var(--primary)] hover:underline"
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
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
        }}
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

      {error ? <ErrorNotice message={error} /> : null}

      <Button size="lg" fullWidth loading={busy} disabled={!username || !password} onClick={() => void submit()}>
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
      navigate("/login", { replace: true, state: { passwordReset: true } });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not reset your password");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame
      title={step === "request" ? "Reset your password" : "Enter your code"}
      subtitle={
        step === "request"
          ? "We will send a one-time code to the email or phone on your account."
          : "A six-digit code was sent. It expires shortly."
      }
      footer={
        <Link to="/login" className="inline-flex min-h-11 items-center gap-1 font-bold text-[var(--primary)] hover:underline">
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
        onKeyDown={(e) => {
          if (step === "request" && e.key === "Enter") void requestCode();
        }}
      />
      {step === "reset" ? (
        <>
          <Input
            label="6-digit code"
            value={otp}
            inputMode="numeric"
            maxLength={6}
            onChange={(e) => setOtp(e.target.value.replace(/\D/g, "").slice(0, 6))}
            onKeyDown={(e) => {
              if (e.key === "Enter") void reset();
            }}
            hint="Check your email or messages"
          />
          <Input
            label="New password"
            type="password"
            value={password}
            autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void reset();
            }}
            hint="At least 8 characters"
          />
        </>
      ) : null}

      {error ? <ErrorNotice message={error} /> : null}

      {step === "request" ? (
        <Button size="lg" fullWidth loading={busy} disabled={!login.trim()} onClick={() => void requestCode()}>
          <MailCheck size={17} /> Send reset code
        </Button>
      ) : (
        <Button
          size="lg"
          fullWidth
          loading={busy}
          disabled={!/^\d{6}$/.test(otp) || password.length < 8}
          onClick={() => void reset()}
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
