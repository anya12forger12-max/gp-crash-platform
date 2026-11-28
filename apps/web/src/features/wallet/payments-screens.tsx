import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { ReactReduxContext } from "react-redux";
import { Button, Card, CopyField, ErrorState, Input, SectionTitle, Select, Skeleton, Badge } from "@gp/ui";
import { endpoints } from "../../api/client.js";
import { DepositQr } from "./qr-code.js";

/**
 * Connectivity is mirrored into `session.online` by the app shell, but these
 * screens are also rendered standalone (lazy routes and tests). Read both: the
 * browser signal is authoritative when no Provider exists, and either source
 * going offline must stop money actions immediately.
 */
const noopSubscribe = (_onChange: () => void) => () => {};

function useOnline(): boolean {
  const [browserOnline, setBrowserOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const reduxContext = useContext(ReactReduxContext);

  useEffect(() => {
    const sync = () => setBrowserOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    // A flip between render and subscription must not leave a stale "online".
    sync();
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  const subscribe = useCallback(
    (onChange: () => void) =>
      reduxContext ? reduxContext.store.subscribe(onChange) : noopSubscribe(onChange),
    [reduxContext],
  );
  const getSnapshot = useCallback(() => {
    const state = reduxContext?.store.getState() as
      | { session?: { online?: boolean } }
      | undefined;
    return state?.session?.online ?? null;
  }, [reduxContext]);
  const storeOnline = useSyncExternalStore(subscribe, getSnapshot, () => null);

  return browserOnline && storeOnline !== false;
}

const OFFLINE_MESSAGE =
  "You are offline. Money actions are paused until you reconnect — no request was sent.";

function OfflineNotice() {
  return (
    <p
      role="status"
      data-testid="offline-message"
      className="rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] p-3 text-[var(--text-sm)] text-[var(--warning)]"
    >
      {OFFLINE_MESSAGE}
    </p>
  );
}

export function CryptoDepositScreen() {
  const navigate = useNavigate();
  const online = useOnline();
  const [coin, setCoin] = useState("USDT");
  const [network, setNetwork] = useState("TRC20");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deposit, setDeposit] = useState<{ paymentId: string; address: string; qrData: string; requiredConfirmations: number } | null>(null);

  const fetchAddress = async () => {
    if (!online) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await endpoints.depositCrypto({ coin, network });
      setDeposit(r);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create deposit"); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Crypto deposit</SectionTitle>
      <Card className="flex flex-col gap-3 p-4">
        <div className="grid grid-cols-2 gap-2">
          <Select label="Coin" value={coin} onChange={setCoin} options={["USDT", "BTC", "ETH", "SOL"].map((c) => ({ value: c, label: c }))} />
          <Select label="Network" value={network} onChange={setNetwork} options={["TRC20", "ERC20", "BEP20", "SOL"].map((n) => ({ value: n, label: n }))} />
        </div>
        {!online ? <OfflineNotice /> : null}
        {!deposit ? (
          <Button
            fullWidth
            size="lg"
            loading={busy}
            disabled={!online}
            data-testid="crypto-deposit-submit"
            onClick={() => void fetchAddress()}
          >
            Get deposit address
          </Button>
        ) : (
          <>
            <DepositQr value={deposit.qrData} label={`QR code for ${coin} on ${network} deposit address`} />
            <CopyField label={`Send only ${coin} on ${network}`} value={deposit.address} />
            <div className="flex items-start gap-2 rounded-[var(--radius-input)] border border-[color-mix(in_srgb,var(--warning)_35%,transparent)] bg-[color-mix(in_srgb,var(--warning)_10%,transparent)] p-3 text-[var(--text-xs)] text-[var(--warning)]">
              <span aria-hidden>⚠️</span>
              <span>
                Network warning: send only {coin} on {network}. Requires {deposit.requiredConfirmations} confirmations.
              </span>
            </div>
            <Badge tone="info" className="self-center">Waiting for deposit…</Badge>
            <Button fullWidth onClick={() => navigate(`/payments/${deposit.paymentId}`)}>View payment status</Button>
          </>
        )}
      </Card>
      {error ? <ErrorState message={error} onRetry={online ? () => void fetchAddress() : undefined} /> : null}
    </div>
  );
}

/** Fiat deposit sanity bound; mirrors the platform-wide max bet cap. */
const FIAT_DEPOSIT_MAX = 1_000_000;

export function FiatDepositScreen() {
  const navigate = useNavigate();
  const online = useOnline();
  const [amount, setAmount] = useState("100");
  const [provider, setProvider] = useState("p2p");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n > 0 && n <= FIAT_DEPOSIT_MAX;
  }, [amount]);

  const create = async () => {
    if (!online) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await endpoints.depositFiat({ amount, provider });
      // Only open the provider host the API is contractually allowed to
      // return. A tampered response must not become a javascript:/phishing
      // navigation; `noopener,noreferrer` keeps the opener and referrer out of
      // the new tab either way. Validate before recording a payment so an
      // invalid link isn't shown as a completed checkout.
      let target: URL;
      try {
        target = new URL(r.redirectUrl);
      } catch {
        throw new Error("Invalid checkout link");
      }
      if (target.protocol !== "https:" || !/^pay\.[a-z0-9-]+\.example$/i.test(target.hostname)) {
        throw new Error("Invalid checkout link");
      }
      setPaymentId(r.paymentId);
      window.open(target.href, "_blank", "noopener,noreferrer");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not create deposit"); }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Fiat deposit</SectionTitle>
      <Card className="flex flex-col gap-3 p-4">
        <Input
          label="Amount"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
          aria-label="Amount"
        />
        <Select label="Provider" value={provider} onChange={setProvider} options={[{ value: "p2p", label: "P2P" }, { value: "upi", label: "UPI" }]} />
        {!online ? <OfflineNotice /> : null}
        <Button
          fullWidth
          size="lg"
          loading={busy}
          disabled={!online || !amount || !amountValid}
          data-testid="fiat-deposit-submit"
          onClick={() => void create()}
        >
          Continue to provider
        </Button>
        {paymentId ? (
          <Button fullWidth variant="ghost" onClick={() => navigate(`/payments/${paymentId}`)}>Check status</Button>
        ) : null}
      </Card>
      {error ? <ErrorState message={error} onRetry={online ? () => void create() : undefined} /> : null}
    </div>
  );
}

type WithdrawalRequest = {
  method: "crypto";
  amount: string;
  destination: { address: string };
  idempotencyKey: string;
};

/** One key per user-visible withdrawal attempt, reused unchanged by Retry. */
function withdrawalKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `wd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function WithdrawScreen() {
  const navigate = useNavigate();
  const online = useOnline();
  const [amount, setAmount] = useState("10");
  const [destination, setDestination] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // A failed request is retried verbatim. Editing the form afterwards must not
  // quietly turn "Retry" into a different withdrawal.
  const lastRequest = useRef<WithdrawalRequest | null>(null);

  /** Withdrawal bounds: minimum 1.00000000, maximum 1000000.00000000. */
  const WITHDRAW_MIN = 1;
  const WITHDRAW_MAX = 1_000_000;

  const amountValid = useMemo(() => {
    const n = Number(amount);
    return Number.isFinite(n) && n >= WITHDRAW_MIN && n <= WITHDRAW_MAX;
  }, [amount]);

  const submit = async (request: WithdrawalRequest) => {
    if (!online) {
      setError(OFFLINE_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await endpoints.createWithdrawal(request);
      setPaymentId(r.paymentId);
      setStatus(r.status);
      lastRequest.current = null;
    } catch (e) { setError(e instanceof Error ? e.message : "Withdrawal failed"); }
    finally { setBusy(false); }
  };

  if (paymentId) {
    return (
      <div className="flex flex-col gap-4 p-3">
        <SectionTitle>Withdrawal</SectionTitle>
        <Card className="flex flex-col gap-3 p-4">
          <p className="text-[var(--text-base)] font-semibold">
            {status === "awaiting_approval" ? "Pending approval" : "Withdrawal submitted"}
          </p>
          <p className="text-[var(--text-sm)] text-[var(--text-muted)]">Status: {status}</p>
          <Button fullWidth onClick={() => navigate(`/payments/${paymentId}`)}>View payment status</Button>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Withdraw</SectionTitle>
      <Card className="flex flex-col gap-3 p-4">
        <Input
          label="Amount"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))}
          aria-label="Amount"
        />
        <Input
          label="Destination"
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder="Destination address / account"
          aria-label="Destination"
        />
        {!online ? <OfflineNotice /> : null}
        {!confirming ? (
          <Button
            fullWidth
            size="lg"
            disabled={!online || !amount || !destination.trim() || !amountValid}
            data-testid="withdraw-review"
            onClick={() => setConfirming(true)}
          >
            Review
          </Button>
        ) : (
          <>
            <p className="rounded-lg bg-[var(--surface-2)] p-2 text-[var(--text-sm)]">
              Withdraw {amount} to {destination}
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" className="flex-1" onClick={() => setConfirming(false)}>Back</Button>
              <Button
                className="flex-1"
                loading={busy}
                disabled={!online}
                data-testid="withdraw-confirm"
                onClick={() => {
                  const request: WithdrawalRequest = {
                    method: "crypto",
                    amount,
                    destination: { address: destination },
                    idempotencyKey: withdrawalKey(),
                  };
                  lastRequest.current = request;
                  void submit(request);
                }}
              >
                Confirm
              </Button>
            </div>
          </>
        )}
      </Card>
      {error ? (
        <ErrorState
          message={error}
          onRetry={
            online && lastRequest.current
              ? () => {
                  const request = lastRequest.current;
                  if (request) void submit(request);
                }
              : undefined
          }
        />
      ) : null}
    </div>
  );
}

type PaymentView = {
  id: string; direction: string; method: string; currency: string; amount: string;
  status: string; provider: string; txHash?: string; confirmations: number;
  createdAt: string; updatedAt: string;
};

const TERMINAL_STATUSES = new Set([
  "completed", "confirmed", "rejected", "failed", "cancelled", "canceled", "expired",
]);
const POLL_INTERVAL_MS = 5_000;
const MAX_POLLS = 60; // ~5 minutes of polling before pausing

function idFromPath(pathname: string): string {
  const segments = pathname.split("/").filter(Boolean);
  const last = segments[segments.length - 1] ?? "";
  return last && last !== "payments" ? decodeURIComponent(last) : "";
}

export function PaymentStatusScreen() {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id?: string }>();
  const online = useOnline();
  // Prefer the matched route id; fall back to the current location so a render
  // outside a `<Route>` still polls the id actually on screen.
  const id = params.id || idFromPath(location.pathname) || idFromPath(window.location.pathname);
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  // Bumping this restarts polling after an error or a terminal status.
  const [pollRun, setPollRun] = useState(0);

  const retry = useCallback(() => {
    if (!online) return;
    setError(null);
    setPaused(false);
    setPollRun((run) => run + 1);
  }, [online]);

  useEffect(() => {
    if (!id || paused || !online) return;
    let cancelled = false;
    // Set as soon as polling must stop, before React processes `paused`, so a
    // tick landing in the same frame cannot issue another request.
    let stopped = false;
    let inFlight = false;
    let remaining = MAX_POLLS;

    const poll = async () => {
      if (cancelled || stopped || inFlight) return;
      inFlight = true;
      remaining -= 1;
      try {
        const r = await endpoints.paymentStatus(id);
        // An unmount, id change or Retry makes this response obsolete: never let
        // it overwrite state fetched for a newer id/run.
        if (cancelled) return;
        setPayment(r);
        setError(null);
        if (TERMINAL_STATUSES.has(r.status.toLowerCase())) {
          stopped = true;
          setPaused(true);
          return;
        }
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : "Could not load payment");
        stopped = true;
        setPaused(true);
        return;
      } finally {
        inFlight = false;
      }
      if (!cancelled && remaining <= 0) {
        stopped = true;
        setPaused(true);
      }
    };

    void poll();
    const timer = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      stopped = true;
      clearInterval(timer);
    };
  }, [id, online, paused, pollRun]);

  const statusMessage = !online
    ? "You are offline — status updates are paused until you reconnect."
    : "Status updates are paused. Retry to resume.";

  const pausedPanel = (
    <div
      role="status"
      data-testid="polling-paused"
      className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-input)] border border-[var(--border)] bg-[var(--surface-2)] p-3 text-[var(--text-sm)]"
    >
      <span>{statusMessage}</span>
      <Button size="sm" data-testid="payment-retry" disabled={!online} onClick={retry}>
        Retry
      </Button>
    </div>
  );

  if (error && !payment) {
    return (
      <div className="flex flex-col gap-4 p-3">
        <SectionTitle>Payment status</SectionTitle>
        <ErrorState message={error} />
        {pausedPanel}
      </div>
    );
  }

  if (!payment) {
    return (
      <div className="flex flex-col gap-4 p-3">
        <SectionTitle>Payment status</SectionTitle>
        {(paused || !online) ? pausedPanel : null}
        <Skeleton className="h-40" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 p-3">
      <SectionTitle>Payment status</SectionTitle>
      {error ? (
        <p role="alert" className="text-[var(--text-sm)] text-[var(--danger)]">{error}</p>
      ) : null}
      {(paused || !online) && pausedPanel}
      <Card className="flex flex-col gap-2 p-4">
        <Row label="Amount" value={`${payment.amount} ${payment.currency}`} />
        <Row label="Method" value={payment.method} />
        <Row label="Status" value={payment.status} />
        <Row label="Confirmations" value={String(payment.confirmations)} />
        <Row label="Provider" value={payment.provider} />
        {payment.txHash ? <Row label="Tx hash" value={<code className="truncate text-[var(--text-xs)]">{payment.txHash}</code>} /> : null}
        <Row label="Created" value={new Date(payment.createdAt).toLocaleString()} />
      </Card>
      <Button fullWidth variant="ghost" onClick={() => navigate("/wallet")}>Back to wallet</Button>
    </div>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-[var(--text-sm)] text-[var(--text-muted)]">{label}</span>
      <span className="text-[var(--text-sm)] font-semibold">{value}</span>
    </div>
  );
}
