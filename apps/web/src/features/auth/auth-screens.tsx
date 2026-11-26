import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { useNavigate, useLocation, useSearchParams, Link } from "react-router-dom";
import { useDispatch } from "react-redux";
import { Button, Input } from "@gp/ui";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Chrome,
  Eye,
  EyeOff,
  Gift,
  KeyRound,
  MailCheck,
  ShieldCheck,
} from "lucide-react";
import type { AppDispatch } from "../../app/store.js";
import { sessionEstablished, errorRaised, setRememberNativeSession } from "../../app/store.js";
import { consumeReferral, pendingReferral } from "../referral/referral-capture.js";
import { endpoints } from "../../api/client.js";
import { AuthShell } from "./auth-shell.js";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;

/**
 * `RequireAuth` parks the route a visitor tried to reach in router state as
 * `from`. Sign-in used to ignore it, so every landing-page game CTA bounced
 * through /login and then dropped the player on / instead of the game. Only
 * accept an internal absolute path: router state is client-controlled and must
 * never become an off-site navigation target.
 */
function postAuthDestination(state: unknown): string {
  const from = (state as { from?: unknown } | null)?.from;
  if (
    typeof from !== "string" ||
    !from.startsWith("/") ||
    from.startsWith("//") ||
    from.includes("\\")
  ) {
    return "/";
  }
  if (from === "/login" || from === "/register" || from === "/forgot" || from === "/verify") return "/";
  return from;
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

function ErrorNotice({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_14%,transparent)] px-3 py-2.5 text-[var(--text-sm)] font-semibold text-[var(--danger)]"
    >
      {message}
    </p>
  );
}

function SuccessNotice({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="animate-pop-in rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--success)_32%,transparent)] bg-[color-mix(in_srgb,var(--success)_12%,transparent)] px-3 py-2.5 text-[var(--text-sm)] font-semibold text-[var(--success)]"
    >
      {children}
    </p>
  );
}

/** One control for both password and confirmation, with a real visibility toggle. */
function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  placeholder,
  hint,
  onKeyDown,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: string;
  placeholder?: string;
  hint?: string;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
}) {
  const [show, setShow] = useState(false);
  return (
    <Input
      label={label}
      type={show ? "text" : "password"}
      value={value}
      autoComplete={autoComplete}
      placeholder={placeholder}
      hint={hint}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
      suffix={
        <button
          type="button"
          aria-label={show ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
          onClick={() => setShow((v) => !v)}
          className="grid h-11 w-11 place-items-center rounded-lg text-[var(--text-muted)] transition-colors hover:text-[var(--cyan)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--cyan)]"
        >
          {show ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      }
    />
  );
}

function PasswordStrength({ password }: { password: string }) {
  const strength = (() => {
    let score = 0;
    if (password.length >= 8) score++;
    if (password.length >= 12) score++;
    if (/[A-Z]/.test(password) && /[a-z]/.test(password)) score++;
    if (/\d/.test(password) && /[^A-Za-z0-9]/.test(password)) score++;
    return score;
  })();
  const label = ["Too weak", "Weak", "Fair", "Good", "Strong"][strength]!;
  const color = ["var(--danger)", "var(--danger)", "var(--warning)", "var(--info)", "var(--success)"][strength]!;

  return (
    <div
      role="meter"
      aria-label="Password strength"
      aria-valuemin={0}
      aria-valuemax={4}
      aria-valuenow={strength}
      aria-valuetext={label}
      className="flex items-center gap-3"
    >
      <div className="flex flex-1 gap-1">
        {[0, 1, 2, 3].map((i) => (
          <div
            key={i}
            className="h-1.5 flex-1 rounded-full transition-colors"
            style={{ background: i < strength ? color : "var(--surface-2)" }}
          />
        ))}
      </div>
      <span className="min-w-[4rem] text-right text-[var(--text-xs)] font-bold" style={{ color }}>
        {label}
      </span>
    </div>
  );
}

function Divider() {
  return (
    <div aria-hidden className="flex items-center gap-3 py-1 text-[10px] font-bold uppercase tracking-[0.24em] text-white/30">
      <span className="h-px flex-1 bg-white/10" /> or <span className="h-px flex-1 bg-white/10" />
    </div>
  );
}

/**
 * OAuth needs a provider, credentials and a server-side callback. None is
 * configured, so the control is explicitly unavailable instead of pretending
 * to authenticate the visitor.
 */
function SocialUnavailable() {
  return (
    <div className="flex flex-col gap-2">
      <Divider />
      <Button variant="ghost" size="lg" fullWidth disabled aria-describedby="oauth-note">
        <Chrome size={18} /> Continue with Google
      </Button>
      <p id="oauth-note" className="text-center text-[11px] leading-relaxed text-[var(--text-muted)]">
        Google and Apple sign-in are not enabled on this deployment. Sign in with your account email instead.
      </p>
    </div>
  );
}

export function LoginScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = postAuthDestination(location.state);
  const passwordReset = (location.state as { passwordReset?: boolean } | null)?.passwordReset === true;
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!login.trim() || !password || busy) {
      setError("Enter your email address and password.");
      return;
    }
    setBusy(true);
    setError(null);
    // Only native Preferences can persist a refresh token. Browser tokens stay
    // in memory even when the box is checked.
    setRememberNativeSession(remember);
    try {
      const res = await endpoints.login({
        login: login.trim(),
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
      navigate(destination, { replace: true });
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not sign in";
      setError(message);
      dispatch(errorRaised(message));
    } finally {
      // never leave the button stuck loading
      setBusy(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") void submit();
  };

  return (
    <AuthShell
      eyebrow="SECURE ACCESS"
      title="WELCOME BACK"
      subtitle="Your world is waiting. Sign in to continue."
      footer={
        <>
          New to the empire?{" "}
          <Link
            to="/register"
            state={destination === "/" ? undefined : { from: destination }}
            className="font-bold text-[var(--cyan)] transition-colors hover:underline"
          >
            Create an account <ArrowRight size={13} className="inline" />
          </Link>
        </>
      }
    >
      {passwordReset ? (
        <SuccessNotice>Password updated. Sign in with your new password.</SuccessNotice>
      ) : null}

      <Input
        label="Email address, phone or username"
        value={login}
        autoComplete="username"
        onChange={(e) => setLogin(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="you@example.com"
      />
      <PasswordField
        label="Password"
        value={password}
        autoComplete="current-password"
        placeholder="Enter your password"
        onChange={setPassword}
        onKeyDown={onKeyDown}
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--text-sm)]">
        <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-[var(--text-muted)]">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="h-4 w-4 accent-[var(--cyan)]"
          />
          <span>Remember me</span>
        </label>
        <Link to="/forgot" className="auth-inline-link font-semibold text-[var(--cyan)] transition-colors hover:underline">
          Forgot password?
        </Link>
      </div>

      {error ? <ErrorNotice message={error} /> : null}

      <Button size="lg" fullWidth loading={busy} disabled={!login.trim() || !password} onClick={() => void submit()}>
        Sign In <ArrowRight size={17} />
      </Button>

      <SocialUnavailable />

      <p className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
        <ShieldCheck size={13} className="text-[var(--success)]" />
        Encrypted session · no passwords stored on this device
      </p>
    </AuthShell>
  );
}

export function RegisterScreen() {
  const dispatch = useDispatch<AppDispatch>();
  const navigate = useNavigate();
  const location = useLocation();
  const destination = postAuthDestination(location.state);
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [terms, setTerms] = useState(false);
  // a code captured from the landing deep link prefills the field, and a code
  // arriving while the form is open updates it live
  const [referral, setReferral] = useState(() => pendingReferral() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    const name = fullName.trim();
    const mail = email.trim();
    if (name.length < 2 || name.length > 80) {
      setError("Enter your full name (2–80 characters).");
      return;
    }
    if (!USERNAME_RE.test(username)) {
      setError("Username must be 3–20 letters, numbers or underscores.");
      return;
    }
    if (!EMAIL_RE.test(mail)) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    if (!terms) {
      setError("Accept the terms and privacy policy to continue.");
      return;
    }

    setBusy(true);
    setError(null);
    setRememberNativeSession(true);
    try {
      const res = await endpoints.register({
        fullName: name,
        username,
        email: mail,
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
      navigate(destination, { replace: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the account");
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") void submit();
  };

  const ready = fullName.trim().length >= 2 && USERNAME_RE.test(username) && EMAIL_RE.test(email.trim()) &&
    password.length >= 8 && password === confirmPassword && terms;

  return (
    <AuthShell
      eyebrow="NEW IDENTITY"
      title="JOIN THE EMPIRE"
      subtitle="Create your identity. Discover a different world."
      footer={
        <>
          Already have an account?{" "}
          <Link
            to="/login"
            state={destination === "/" ? undefined : { from: destination }}
            className="font-bold text-[var(--cyan)] transition-colors hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      <Input
        label="Full name"
        value={fullName}
        autoComplete="name"
        placeholder="Your name"
        onChange={(e) => setFullName(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <Input
        label="Username"
        value={username}
        autoComplete="username"
        hint="3–20 characters · letters, numbers and underscores"
        onChange={(e) => setUsername(e.target.value.replace(/\s/g, ""))}
        onKeyDown={onKeyDown}
      />
      <Input
        label="Email address"
        type="email"
        value={email}
        autoComplete="email"
        placeholder="you@example.com"
        onChange={(e) => setEmail(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <PasswordField
        label="Password"
        value={password}
        autoComplete="new-password"
        placeholder="At least 8 characters"
        onChange={setPassword}
        onKeyDown={onKeyDown}
      />
      {password ? <PasswordStrength password={password} /> : null}
      <PasswordField
        label="Confirm password"
        value={confirmPassword}
        autoComplete="new-password"
        placeholder="Repeat your password"
        onChange={setConfirmPassword}
        onKeyDown={onKeyDown}
      />

      <label className="flex items-start gap-2.5 text-[var(--text-xs)] leading-relaxed text-[var(--text-muted)]">
        <input
          type="checkbox"
          checked={terms}
          onChange={(e) => setTerms(e.target.checked)}
          className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--cyan)]"
        />
        <span>
          I agree to the{" "}
          <Link to="/legal/terms" className="auth-inline-link font-semibold text-[var(--cyan)] hover:underline">Terms</Link>
          {" "}and{" "}
          <Link to="/legal/privacy" className="font-semibold text-[var(--cyan)] hover:underline">Privacy Policy</Link>.
        </span>
      </label>

      <details className="rounded-xl border border-white/5 bg-white/[0.02] px-3 py-2">
        <summary className="cursor-pointer text-[var(--text-xs)] font-semibold text-[var(--text-muted)]">
          Referral code · optional
        </summary>
        <Input
          label="Referral code"
          value={referral}
          onChange={(e) => setReferral(e.target.value.toUpperCase())}
          onKeyDown={onKeyDown}
          className="mt-3"
        />
      </details>

      {error ? <ErrorNotice message={error} /> : null}

      <Button size="lg" fullWidth loading={busy} disabled={!ready} onClick={() => void submit()}>
        <Gift size={17} /> Create Account <ArrowRight size={17} />
      </Button>
    </AuthShell>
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
  const [requested, setRequested] = useState(false);

  const requestCode = async () => {
    if (!login.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await endpoints.forgotPassword(login.trim());
      setRequested(true);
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
    <AuthShell
      eyebrow="ACCOUNT RECOVERY"
      title={step === "request" ? "LOST YOUR ACCESS?" : "CLAIM YOUR ACCESS"}
      subtitle={
        step === "request"
          ? "Let's get you back into the neon empire."
          : "A six-digit code was sent. It expires shortly."
      }
      footer={
        <Link to="/login" className="inline-flex items-center gap-1 font-bold text-[var(--cyan)] hover:underline">
          <ArrowLeft size={13} /> Back to login
        </Link>
      }
    >
      <div aria-hidden className="relative mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-white/10 bg-white/[0.03] text-[var(--cyan)]">
        <span className="absolute inset-0 rounded-2xl animate-pulse-glow shadow-[0_0_24px_rgba(0,245,255,.25)]" />
        {step === "request" ? <MailCheck size={25} className="relative" /> : <KeyRound size={25} className="relative" />}
      </div>

      {requested ? (
        <SuccessNotice>Reset code sent. Check your inbox or messages.</SuccessNotice>
      ) : null}

      <Input
        label="Email address, phone or username"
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
          <PasswordField
            label="New password"
            value={password}
            autoComplete="new-password"
            placeholder="At least 8 characters"
            onChange={setPassword}
            onKeyDown={(e) => {
              if (e.key === "Enter") void reset();
            }}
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
          className="min-h-11 text-center text-[var(--text-xs)] font-semibold text-[var(--text-muted)] transition-colors hover:text-[var(--cyan)]"
          onClick={() => {
            setStep("request");
            setOtp("");
            setPassword("");
            setRequested(false);
            setError(null);
          }}
        >
          Use a different account
        </button>
      ) : null}
    </AuthShell>
  );
}

/**
 * Verification is only ever confirmed by the auth service redeeming a signed
 * link. The resend button calls the real endpoint; when no email provider is
 * configured the service answers 503 and the screen says so — never "sent".
 */
export function VerifyEmailScreen() {
  const [params] = useSearchParams();
  const location = useLocation();
  const stateEmail = (location.state as { email?: unknown } | null)?.email;
  const token = params.get("token") ?? "";
  const [email, setEmail] = useState(
    typeof stateEmail === "string" ? stateEmail : (params.get("email") ?? ""),
  );
  const [status, setStatus] = useState<"idle" | "verifying" | "verified">(token ? "verifying" : "idle");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setStatus("verifying");
    void endpoints
      .verifyEmail(token)
      .then((res) => {
        if (cancelled) return;
        if (typeof res.user.email === "string") setEmail(res.user.email);
        setStatus("verified");
        setError(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setStatus("idle");
        setError(e instanceof Error ? e.message : "That verification link could not be used");
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  const resend = async () => {
    if (!EMAIL_RE.test(email.trim()) || busy) {
      setError("Enter a valid email address first.");
      return;
    }
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      await endpoints.resendVerification(email.trim());
      setSent(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send the verification email");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell
      eyebrow="IDENTITY CHECK"
      title="VERIFY YOUR IDENTITY"
      subtitle="Secure your account with one confirmation. Your next session starts here."
      footer={
        <Link to="/" className="inline-flex items-center gap-1 font-bold text-[var(--cyan)] hover:underline">
          Enter the empire <ArrowRight size={13} />
        </Link>
      }
    >
      <div aria-hidden className="relative mx-auto grid h-16 w-16 place-items-center rounded-full border border-white/10 bg-white/[0.03] text-[var(--cyan)]">
        <span className="absolute inset-0 rounded-full animate-pulse-glow shadow-[0_0_28px_rgba(0,245,255,.3)]" />
        {status === "verified" ? <CheckCircle2 size={28} className="relative text-[var(--success)]" /> : <MailCheck size={28} className="relative" />}
      </div>

      {status === "verifying" ? (
        <p role="status" className="text-center text-[var(--text-sm)] font-semibold text-[var(--cyan)]">
          Verifying your link…
        </p>
      ) : null}
      {status === "verified" ? (
        <SuccessNotice>Identity verified. Your email address is confirmed.</SuccessNotice>
      ) : null}
      {sent ? <SuccessNotice>Verification email sent. Check your inbox.</SuccessNotice> : null}
      {error ? <ErrorNotice message={error} /> : null}

      <Input
        label="Email address"
        type="email"
        value={email}
        autoComplete="email"
        placeholder="you@example.com"
        disabled={status === "verified"}
        onChange={(e) => {
          setEmail(e.target.value);
          setSent(false);
        }}
        hint="We only use this to send your verification link."
      />

      {status !== "verified" ? (
        <Button size="lg" fullWidth loading={busy} disabled={!EMAIL_RE.test(email.trim())} onClick={() => void resend()}>
          <MailCheck size={17} /> Resend verification email
        </Button>
      ) : null}

      <div className="flex items-center justify-between gap-2 border-t border-white/[0.07] pt-4 text-[var(--text-sm)]">
        <Link to="/profile" className="font-semibold text-[var(--text-muted)] transition-colors hover:text-[var(--cyan)]">
          Change email
        </Link>
        <Link to="/login" className="font-semibold text-[var(--cyan)] transition-colors hover:underline">
          Back to login
        </Link>
      </div>
    </AuthShell>
  );
}
